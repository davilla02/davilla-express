'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { PIPELINE, STATUSES, quote } = require('./rates');

// ---------------------------------------------------------------------------
// Storage: one SQLite file, users + sessions + shipments + status events +
// a payments ledger (records only — no real money moves through this app).
// Passwords are hashed with scrypt; sessions are random cookie tokens.
// ---------------------------------------------------------------------------

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shipments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracking TEXT UNIQUE NOT NULL,
      sender_name TEXT NOT NULL, sender_phone TEXT NOT NULL,
      receiver_name TEXT NOT NULL, receiver_phone TEXT NOT NULL,
      from_zone TEXT NOT NULL, from_city TEXT NOT NULL,
      to_zone TEXT NOT NULL, to_city TEXT NOT NULL,
      weight_kg REAL NOT NULL, service TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_xof INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Booked',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS status_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL REFERENCES shipments(id),
      status TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL REFERENCES shipments(id),
      amount_xof INTEGER NOT NULL,
      method TEXT NOT NULL,
      paid INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

const now = () => new Date().toISOString();

// --- passwords -------------------------------------------------------------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function createUser(db, username, password) {
  const info = db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run(username, hashPassword(password), now());
  return info.lastInsertRowid;
}

function authenticate(db, username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user) return null;
  return verifyPassword(password, user.password_hash) ? user : null;
}

// --- sessions ---------------------------------------------------------------
function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expires);
  return token;
}

function userForSession(db, token) {
  if (!token) return null;
  const row = db.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?'
  ).get(token, now());
  return row || null;
}

function deleteSession(db, token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// --- shipments ---------------------------------------------------------------
const TRACKING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no easily-confused characters

function generateTracking(db) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let suffix = '';
    for (let i = 0; i < 6; i++) suffix += TRACKING_ALPHABET[crypto.randomInt(TRACKING_ALPHABET.length)];
    const tracking = `DVX-2026-${suffix}`;
    const clash = db.prepare('SELECT id FROM shipments WHERE tracking = ?').get(tracking);
    if (!clash) return tracking;
  }
  throw new Error('Could not generate a unique tracking number.');
}

const REQUIRED_FIELDS = ['sender_name', 'sender_phone', 'receiver_name', 'receiver_phone',
  'from_zone', 'from_city', 'to_zone', 'to_city', 'weight_kg', 'service'];

function validateBooking(data) {
  const errors = [];
  for (const f of REQUIRED_FIELDS) {
    if (data[f] === undefined || data[f] === null || String(data[f]).trim() === '') {
      errors.push(`Missing field: ${f}`);
    }
  }
  if (errors.length) return errors;
  try { quote(data.from_zone, data.to_zone, data.weight_kg); }
  catch (e) { errors.push(e.message); }
  const { SERVICES } = require('./rates');
  if (!SERVICES[data.service]) errors.push(`Unknown service: ${data.service}`);
  return errors;
}

function createShipment(db, data) {
  const errors = validateBooking(data);
  if (errors.length) throw new Error(errors.join('; '));
  const tracking = generateTracking(db);
  const price = quote(data.from_zone, data.to_zone, data.weight_kg);
  const ts = now();
  const info = db.prepare(`
    INSERT INTO shipments (tracking, sender_name, sender_phone, receiver_name, receiver_phone,
      from_zone, from_city, to_zone, to_city, weight_kg, service, description, price_xof, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Booked', ?, ?)
  `).run(tracking, data.sender_name.trim(), data.sender_phone.trim(), data.receiver_name.trim(),
    data.receiver_phone.trim(), data.from_zone, data.from_city.trim(), data.to_zone, data.to_city.trim(),
    Number(data.weight_kg), data.service, String(data.description || '').trim(), price, ts, ts);
  const id = info.lastInsertRowid;
  db.prepare('INSERT INTO status_events (shipment_id, status, at) VALUES (?, ?, ?)').run(id, 'Booked', ts);
  return getShipment(db, id);
}

function getShipment(db, id) {
  return db.prepare('SELECT * FROM shipments WHERE id = ?').get(id) || null;
}

function getByTracking(db, tracking) {
  const t = String(tracking || '').trim().toUpperCase();
  return db.prepare('SELECT * FROM shipments WHERE tracking = ?').get(t) || null;
}

function eventsFor(db, shipmentId) {
  return db.prepare('SELECT * FROM status_events WHERE shipment_id = ? ORDER BY id ASC').all(shipmentId);
}

function listShipments(db, { status = '', q = '' } = {}) {
  let sql = 'SELECT * FROM shipments WHERE 1=1';
  const params = [];
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (q) {
    sql += ' AND (tracking LIKE ? OR sender_phone LIKE ? OR receiver_phone LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  sql += ' ORDER BY id DESC';
  return db.prepare(sql).all(...params);
}

function countsByStatus(db) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM shipments GROUP BY status').all();
  const counts = {};
  for (const s of STATUSES) counts[s] = 0;
  for (const r of rows) counts[r.status] = r.n;
  counts.Total = db.prepare('SELECT COUNT(*) AS n FROM shipments').get().n;
  return counts;
}

function lastPipelineStatus(db, shipmentId) {
  const events = eventsFor(db, shipmentId);
  for (let i = events.length - 1; i >= 0; i--) {
    if (PIPELINE.includes(events[i].status)) return events[i].status;
  }
  return 'Booked';
}

function advanceStatus(db, shipmentId, next) {
  const { canAdvanceFrom } = require('./rates');
  const s = getShipment(db, shipmentId);
  if (!s) throw new Error('Shipment not found.');
  const last = lastPipelineStatus(db, shipmentId);
  if (!canAdvanceFrom(s.status, next, last)) {
    throw new Error(`Cannot move a shipment from "${s.status}" to "${next}".`);
  }
  const ts = now();
  db.prepare('UPDATE shipments SET status = ?, updated_at = ? WHERE id = ?').run(next, ts, shipmentId);
  db.prepare('INSERT INTO status_events (shipment_id, status, at) VALUES (?, ?, ?)').run(shipmentId, next, ts);
  return getShipment(db, shipmentId);
}

// --- payments ledger (records only) -------------------------------------------
const PAYMENT_METHODS = ['cash', 'mobile money', 'bank'];

function addPayment(db, shipmentId, { amount_xof, method, paid, note }) {
  const amount = Number(amount_xof);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Payment amount must be a positive number.');
  if (!PAYMENT_METHODS.includes(method)) throw new Error(`Unknown payment method: ${method}`);
  const info = db.prepare('INSERT INTO payments (shipment_id, amount_xof, method, paid, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(shipmentId, Math.round(amount), method, paid ? 1 : 0, String(note || ''), now());
  return info.lastInsertRowid;
}

function paymentsFor(db, shipmentId) {
  return db.prepare('SELECT * FROM payments WHERE shipment_id = ? ORDER BY id ASC').all(shipmentId);
}

module.exports = {
  openDb, hashPassword, verifyPassword, createUser, authenticate,
  createSession, userForSession, deleteSession,
  generateTracking, validateBooking, createShipment, getShipment, getByTracking,
  eventsFor, listShipments, countsByStatus, advanceStatus,
  PAYMENT_METHODS, addPayment, paymentsFor,
};
