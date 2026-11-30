# Davilla Express

A small shipping & logistics web app for a local courier business: public booking, instant quotes, parcel tracking with a live status timeline, and a staff desk for moving shipments and keeping a payments ledger.

Built for **Davilla Express — Lomé** (demo business). Parcels move across four zones: Local (inside Lomé), National (Togo), Regional (WAEMU neighbours) and International.

## Features

- **Home page** with a tracking box and a quote calculator
- **Zones & rates** in one config module (`lib/rates.js`) — price = base + per-kg × weight, rounded to the nearest 50 XOF; the route is priced on the farther zone
- **Guest booking** (no account): sender/receiver, route, weight, service — returns a tracking number (`DVX-2026-XXXXXX`) and the price at once
- **Public tracking page**: status timeline — Booked → Picked Up → In Transit → Arrived at Hub → Out for Delivery → Delivered — with timestamps, plus a clear "not found" state
- **Staff desk** (login required): dashboard counts by status, shipment list with status filter and search by tracking number or phone, shipment detail with **forward-only** status moves (plus Exception / Cancelled), and a payments ledger
- **Sessions** with scrypt-hashed passwords and cookie login; staff routes redirect to the login page when signed out

## Quick start

Requires Node.js ≥ 22. No dependencies to install.

```bash
node scripts/seed-demo.js   # creates the demo database, owner account and demo shipments
node server.js              # serves on PORT (default 3000)
```

Then open http://localhost:3000.

**Demo login:** username `demo`, password `demo1234`.

Useful commands:

```bash
npm run check   # syntax-check all JavaScript
npm test        # run the test suite
npm run smoke   # end-to-end smoke test over real HTTP
```

The database is a single SQLite file (`davilla-express.db` by default; set `DB_PATH` to change it).

## Honest limits

- **Payments are records only.** The ledger writes down what was paid, by hand, outside the app. This app never processes, moves or holds real money.
- **No carrier integrations.** Statuses are updated by staff; there is no connection to any real shipping company, and tracking reflects what staff enter.
- **Demo data is fictional.** Every name, phone number and parcel in the seed data was invented for demonstration.
- Rates in `lib/rates.js` are example prices for the demo business — change them in that one file.

## License

MIT — see [LICENSE](LICENSE). © 2026 David Richard (Davilla Technologies).
