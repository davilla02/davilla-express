'use strict';

const path = require('node:path');
const store = require('../lib/store');
const { seed } = require('../lib/seed');

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'davilla-express.db');
const db = store.openDb(dbPath);
const made = seed(db);
console.log(`Seeded Davilla Express — Lomé into ${dbPath}`);
console.log('Owner login: demo / demo1234');
for (const s of made) console.log(`  ${s.tracking}  ${s.status.padEnd(16)} ${s.from_city} -> ${s.to_city}  ${s.price_xof} XOF`);
db.close();
