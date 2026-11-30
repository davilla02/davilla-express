'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ZONES, quote, canAdvance } = require('../lib/rates');
const store = require('../lib/store');
const { createServer } = require('../server');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvx-test-'));
  return store.openDb(path.join(dir, 'test.db'));
}

const BOOKING = {
  sender_name: 'Test Sender', sender_phone: '+228 90 00 00 01',
  receiver_name: 'Test Receiver', receiver_phone: '+228 90 00 00 02',
  from_zone: 'local', from_city: 'Lomé', to_zone: 'national', to_city: 'Kara',
  weight_kg: 2, service: 'standard', description: 'Test parcel',
};

// ------------------------------------------------------------- quote math ---
test('quote: local route uses local base + per-kg', () => {
  assert.equal(quote('local', 'local', 2), ZONES.local.base + ZONES.local.perKg * 2); // 1400
});

test('quote: national route', () => {
  assert.equal(quote('local', 'national', 2.5), 2500 + 500 * 2.5); // 3750
});

test('quote: regional route priced on the farther zone, both directions', () => {
  assert.equal(quote('local', 'regional', 8), 7500 + 1500 * 8); // 19500
  assert.equal(quote('regional', 'local', 8), 19500);
});

test('quote: international route', () => {
  assert.equal(quote('national', 'international', 1), 25000 + 5000); // 30000
});

test('quote: rounds to the nearest 50 XOF', () => {
  assert.equal(quote('local', 'local', 1.13) % 50, 0);
  assert.equal(quote('local', 'local', 1.13), 1250); // 1226 -> 1250
});

test('quote: rejects bad weight and unknown zones', () => {
  assert.throws(() => quote('local', 'local', 0), /positive/);
  assert.throws(() => quote('local', 'local', -3), /positive/);
  assert.throws(() => quote('local', 'moon', 1), /Unknown zone/);
});

// ------------------------------------------------------------- tracking -----
test('tracking number format is DVX-2026-XXXXXX', () => {
  const db = tempDb();
  const s = store.createShipment(db, BOOKING);
  assert.match(s.tracking, /^DVX-2026-[A-Z0-9]{6}$/);
  db.close();
});

test('tracking numbers are unique across many shipments', () => {
  const db = tempDb();
  const seen = new Set();
  for (let i = 0; i < 60; i++) seen.add(store.createShipment(db, BOOKING).tracking);
  assert.equal(seen.size, 60);
  db.close();
});

// -------------------------------------------------------------- pipeline ----
test('pipeline: forward-only, one step at a time', () => {
  assert.equal(canAdvance('Booked', 'Picked Up'), true);
  assert.equal(canAdvance('Booked', 'In Transit'), false); // skipping is not allowed
  assert.equal(canAdvance('In Transit', 'Picked Up'), false); // no going back
  assert.equal(canAdvance('Picked Up', 'Picked Up'), false);
});

test('pipeline: terminal states cannot move', () => {
  assert.equal(canAdvance('Delivered', 'Exception'), false);
  assert.equal(canAdvance('Delivered', 'Cancelled'), false);
  assert.equal(canAdvance('Cancelled', 'Booked'), false);
});

test('pipeline: Exception and Cancelled allowed from non-terminal states', () => {
  assert.equal(canAdvance('In Transit', 'Exception'), true);
  assert.equal(canAdvance('In Transit', 'Cancelled'), true);
});

test('store: advancing a shipment enforces the pipeline and writes events', () => {
  const db = tempDb();
  const s = store.createShipment(db, BOOKING);
  assert.throws(() => store.advanceStatus(db, s.id, 'Delivered'), /Cannot move/);
  store.advanceStatus(db, s.id, 'Picked Up');
  store.advanceStatus(db, s.id, 'In Transit');
  const events = store.eventsFor(db, s.id).map(e => e.status);
  assert.deepEqual(events, ['Booked', 'Picked Up', 'In Transit']);
  db.close();
});

test('store: exception can resume at the next pipeline step', () => {
  const db = tempDb();
  const s = store.createShipment(db, BOOKING);
  store.advanceStatus(db, s.id, 'Picked Up');
  store.advanceStatus(db, s.id, 'Exception');
  assert.throws(() => store.advanceStatus(db, s.id, 'Delivered'), /Cannot move/);
  const resumed = store.advanceStatus(db, s.id, 'In Transit');
  assert.equal(resumed.status, 'In Transit');
  db.close();
});

// -------------------------------------------------------------- booking -----
test('booking validation: missing fields are rejected', () => {
  const errors = store.validateBooking({ sender_name: 'Only Name' });
  assert.ok(errors.length >= 5);
  assert.ok(errors.some(e => e.includes('receiver_name')));
  const db = tempDb();
  assert.throws(() => store.createShipment(db, { sender_name: 'x' }), /Missing field/);
  db.close();
});

test('booking validation: a complete booking passes and is priced by the quote', () => {
  assert.deepEqual(store.validateBooking(BOOKING), []);
  const db = tempDb();
  const s = store.createShipment(db, BOOKING);
  assert.equal(s.price_xof, quote('local', 'national', 2));
  assert.equal(s.status, 'Booked');
  db.close();
});

// -------------------------------------------------------------- payments ----
test('payments ledger: records payments and rejects bad ones', () => {
  const db = tempDb();
  const s = store.createShipment(db, BOOKING);
  store.addPayment(db, s.id, { amount_xof: 1000, method: 'cash', paid: 1 });
  store.addPayment(db, s.id, { amount_xof: 500, method: 'mobile money', paid: 0 });
  const rows = store.paymentsFor(db, s.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].paid, 1);
  assert.throws(() => store.addPayment(db, s.id, { amount_xof: -5, method: 'cash', paid: 1 }), /positive/);
  assert.throws(() => store.addPayment(db, s.id, { amount_xof: 5, method: 'card', paid: 1 }), /Unknown payment method/);
  db.close();
});

// ------------------------------------------------------------------ auth ----
test('auth: scrypt password verifies, wrong password is rejected', () => {
  const db = tempDb();
  store.createUser(db, 'demo', 'demo1234');
  assert.ok(store.authenticate(db, 'demo', 'demo1234'));
  assert.equal(store.authenticate(db, 'demo', 'wrong-password'), null);
  assert.equal(store.authenticate(db, 'nobody', 'demo1234'), null);
  db.close();
});

async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvx-http-'));
  const dbPath = path.join(dir, 'test.db');
  const seedDb = store.openDb(dbPath);
  store.createUser(seedDb, 'demo', 'demo1234');
  seedDb.close();
  const server = createServer(dbPath);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('http: admin routes require a session (redirect to login)', async () => {
  const { server, base } = await startTestServer();
  const res = await fetch(`${base}/admin`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /\/login/);
  server.close();
});

test('http: wrong password gets 401, right password reaches the dashboard', async () => {
  const { server, base } = await startTestServer();
  const bad = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'demo', password: 'nope' }),
  });
  assert.equal(bad.status, 401);
  const good = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'demo', password: 'demo1234' }),
  });
  assert.equal(good.status, 302);
  const cookie = good.headers.get('set-cookie');
  assert.ok(cookie && cookie.includes('sid='));
  const dash = await fetch(`${base}/admin`, { headers: { Cookie: cookie.split(';')[0] } });
  assert.equal(dash.status, 200);
  assert.match(await dash.text(), /Staff desk/);
  server.close();
});

test('http: public booking flow creates a trackable shipment', async () => {
  const { server, base } = await startTestServer();
  const res = await fetch(`${base}/book`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(BOOKING),
  });
  assert.equal(res.status, 201);
  const html = await res.text();
  const m = html.match(/DVX-2026-[A-Z0-9]{6}/);
  assert.ok(m, 'confirmation page shows a tracking number');
  const track = await fetch(`${base}/track?number=${m[0]}`);
  assert.equal(track.status, 200);
  assert.match(await track.text(), /Booked/);
  const missing = await fetch(`${base}/track?number=DVX-2026-ZZZZZZ`);
  assert.match(await missing.text(), /Not found/);
  server.close();
});
