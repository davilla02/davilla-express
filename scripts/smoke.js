'use strict';

// Smoke test: seeds a temp database, starts the real server on a test port,
// then walks the whole public + staff journey over real HTTP.
// Prints PASS/FAIL lines and exits non-zero on any failure.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3217;
const BASE = `http://127.0.0.1:${PORT}`;
let failures = 0;

function check(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
}

async function waitForServer(tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(BASE + '/'); if (r.ok) return true; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvx-smoke-'));
  const dbPath = path.join(dir, 'smoke.db');

  // Seed the temp DB (demo owner + demo shipments).
  const store = require('../lib/store');
  const { seed } = require('../lib/seed');
  const db = store.openDb(dbPath);
  seed(db);
  db.close();

  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath },
    stdio: 'pipe',
  });

  try {
    check('server starts', await waitForServer());

    const home = await fetch(BASE + '/');
    const homeHtml = await home.text();
    check('home page loads (200)', home.status === 200);
    check('home shows tracking box and services', homeHtml.includes('Track') && homeHtml.includes('Freight'));

    const quoteRes = await fetch(`${BASE}/quote?from=local&to=regional&weight=8`);
    const quoteHtml = await quoteRes.text();
    check('quote: Lomé -> regional, 8 kg = 19,500 XOF', quoteRes.status === 200 && quoteHtml.includes('19,500 XOF'));

    const bookRes = await fetch(`${BASE}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        sender_name: 'Smoke Sender', sender_phone: '+228 90 00 00 09',
        receiver_name: 'Smoke Receiver', receiver_phone: '+228 90 00 00 10',
        from_zone: 'local', from_city: 'Lomé', to_zone: 'national', to_city: 'Kara',
        weight_kg: '2', service: 'standard', description: 'Smoke test parcel',
      }),
    });
    const bookHtml = await bookRes.text();
    const m = bookHtml.match(/DVX-2026-[A-Z0-9]{6}/);
    check('booking returns a tracking number', bookRes.status === 201 && !!m, m ? m[0] : 'none found');
    const tracking = m[0];

    const track1 = await fetch(`${BASE}/track?number=${tracking}`);
    const track1Html = await track1.text();
    check('new shipment tracks as Booked', track1.status === 200 && track1Html.includes('Booked'));

    const loginRes = await fetch(`${BASE}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'demo', password: 'demo1234' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    check('staff login as demo works', loginRes.status === 302 && cookie.includes('sid='));

    const listRes = await fetch(`${BASE}/admin/shipments?q=${tracking}`, { headers: { Cookie: cookie } });
    const listHtml = await listRes.text();
    const idMatch = listHtml.match(/\/admin\/shipments\/(\d+)/);
    check('shipment appears in the staff list', listRes.status === 200 && !!idMatch);
    const id = idMatch[1];

    const advRes = await fetch(`${BASE}/admin/shipments/${id}/status`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ status: 'Picked Up' }),
    });
    check('staff advances the status', advRes.status === 302);

    const track2 = await fetch(`${BASE}/track?number=${tracking}`);
    const track2Html = await track2.text();
    check('public timeline moved to Picked Up', track2Html.includes('Picked Up'));
  } catch (err) {
    check('smoke run completed without exceptions', false, err.message);
  } finally {
    child.kill();
  }

  console.log(failures === 0 ? '\nSMOKE: ALL PASS' : `\nSMOKE: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})();
