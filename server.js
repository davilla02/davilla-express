'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const store = require('./lib/store');
const { ZONES, SERVICES, PIPELINE, STATUSES, quote, canAdvanceFrom } = require('./lib/rates');

const CSS = fs.readFileSync(path.join(__dirname, 'public', 'style.css'), 'utf8');

// ---------------------------------------------------------------- helpers ---
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const money = n => `${Number(n).toLocaleString('en-US')} XOF`;
const fmtDate = iso => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function layout(title, body, user) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — Davilla Express</title><style>${CSS}</style></head>
<body>
<header class="topbar"><a class="brand" href="/">Davilla <span>Express</span></a>
<nav><a href="/">Home</a><a href="/book">Book a shipment</a><a href="/track">Track</a>${user ? '<a href="/admin">Staff desk</a>' : '<a href="/login">Staff login</a>'}</nav></header>
<main>${body}</main>
<footer><p><strong>Davilla Express — Lomé.</strong> Parcels across Togo, the region and the world.</p>
<p class="fine">Demo build. Demo data is fictional. This app keeps records only — it never processes real payments.</p></footer>
</body></html>`;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(raw))));
    req.on('error', reject);
  });
}

function redirect(res, to) { res.writeHead(302, { Location: to }); res.end(); }
function send(res, status, html) { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); }

// ------------------------------------------------------------------ pages ---
function zoneOptions(selected) {
  return Object.values(ZONES).map(z => `<option value="${z.key}" ${z.key === selected ? 'selected' : ''}>${esc(z.label)}</option>`).join('');
}
function serviceOptions(selected) {
  return Object.values(SERVICES).map(s => `<option value="${s.key}" ${s.key === selected ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
}

function homePage(quoteResult) {
  const pricingRows = Object.values(ZONES).map(z =>
    `<tr><td>${esc(z.label)}</td><td>${money(z.base)}</td><td>${money(z.perKg)} / kg</td></tr>`).join('');
  const body = `
<section class="hero">
  <h1>Your parcel, <span>moved with care.</span></h1>
  <p>Davilla Express carries parcels from Lomé across Togo, the WAEMU region and the world — booked in a minute, tracked at every step.</p>
  <form class="trackbox" action="/track" method="get">
    <input name="number" placeholder="Enter tracking number, e.g. DVX-2026-ABC123" required>
    <button type="submit">Track</button>
  </form>
</section>

<section class="card">
  <h2>Get a quote</h2>
  <form class="grid" action="/quote" method="get">
    <label>From zone <select name="from">${zoneOptions('local')}</select></label>
    <label>To zone <select name="to">${zoneOptions('national')}</select></label>
    <label>Weight (kg) <input name="weight" type="number" step="0.1" min="0.1" value="1" required></label>
    <button type="submit">Calculate price</button>
  </form>
  ${quoteResult ? `<p class="quote-result">${quoteResult}</p>` : ''}
</section>

<section>
  <h2>Our services</h2>
  <div class="cards3">
    ${Object.values(SERVICES).map(s => `<div class="card"><h3>${esc(s.label)}</h3><p>${esc(s.blurb)}</p></div>`).join('')}
  </div>
</section>

<section class="card">
  <h2>How it works</h2>
  <ol class="steps">
    <li><strong>Book.</strong> Fill the booking form — you get a tracking number at once.</li>
    <li><strong>We collect.</strong> Our rider picks the parcel up, or you drop it at the Lomé desk.</li>
    <li><strong>Track it.</strong> Follow every step on the tracking page, from pickup to delivery.</li>
    <li><strong>Delivered.</strong> The receiver signs, and the timeline closes with the time.</li>
  </ol>
</section>

<section class="card">
  <h2>Coverage &amp; prices</h2>
  <p>Four zones. One honest formula: <strong>price = base + per-kg × weight</strong>, rounded to the nearest 50 XOF. The route is priced on the farther zone.</p>
  <table><thead><tr><th>Zone</th><th>Base</th><th>Per kg</th></tr></thead><tbody>${pricingRows}</tbody></table>
  <ul>${Object.values(ZONES).map(z => `<li><strong>${esc(z.label)}:</strong> ${esc(z.blurb)}</li>`).join('')}</ul>
</section>`;
  return layout('Home', body, null);
}

function bookPage(values = {}, errors = []) {
  const v = k => esc(values[k] ?? '');
  const body = `
<h1>Book a shipment</h1>
<p>No account needed. Fill the form and you will receive your tracking number immediately.</p>
${errors.length ? `<div class="error"><strong>Please fix:</strong><ul>${errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
<form class="grid card" action="/book" method="post">
  <label>Sender name <input name="sender_name" value="${v('sender_name')}" required></label>
  <label>Sender phone <input name="sender_phone" value="${v('sender_phone')}" required></label>
  <label>Receiver name <input name="receiver_name" value="${v('receiver_name')}" required></label>
  <label>Receiver phone <input name="receiver_phone" value="${v('receiver_phone')}" required></label>
  <label>From zone <select name="from_zone">${zoneOptions(values.from_zone || 'local')}</select></label>
  <label>From city <input name="from_city" value="${v('from_city')}" required></label>
  <label>To zone <select name="to_zone">${zoneOptions(values.to_zone || 'national')}</select></label>
  <label>To city <input name="to_city" value="${v('to_city')}" required></label>
  <label>Weight (kg) <input name="weight_kg" type="number" step="0.1" min="0.1" value="${v('weight_kg')}" required></label>
  <label>Service <select name="service">${serviceOptions(values.service || 'standard')}</select></label>
  <label class="wide">What is in the parcel? <input name="description" value="${v('description')}"></label>
  <button type="submit">Book shipment</button>
</form>`;
  return layout('Book a shipment', body, null);
}

function bookedPage(s) {
  const body = `
<section class="card center">
  <h1>Shipment booked ✓</h1>
  <p>Your tracking number is</p>
  <p class="tracking-big">${esc(s.tracking)}</p>
  <p>Price: <strong>${money(s.price_xof)}</strong> · ${esc(s.from_city)} → ${esc(s.to_city)} · ${s.weight_kg} kg · ${esc(SERVICES[s.service].label)}</p>
  <p><a class="button" href="/track?number=${encodeURIComponent(s.tracking)}">Track this parcel</a></p>
  <p class="fine">Keep the number safe — it is how you and the receiver follow the parcel.</p>
</section>`;
  return layout('Booked', body, null);
}

function timelineHtml(db, s) {
  const events = store.eventsFor(db, s.id);
  const atByStatus = {};
  for (const e of events) atByStatus[e.status] = e.at;
  const reached = PIPELINE.filter(st => atByStatus[st]);
  const lastReached = reached.length ? reached[reached.length - 1] : null;
  const currentIdx = lastReached ? PIPELINE.indexOf(lastReached) : -1;
  const items = PIPELINE.map((st, i) => {
    const cls = atByStatus[st] ? (i === currentIdx && s.status !== 'Delivered' ? 'current' : 'done') : '';
    const when = atByStatus[st] ? fmtDate(atByStatus[st]) : '—';
    return `<li class="${cls}"><span class="dot"></span><div><strong>${esc(st)}</strong><br><small>${when}</small></div></li>`;
  }).join('');
  let note = '';
  if (s.status === 'Exception') note = `<p class="error">This shipment has an <strong>Exception</strong> — our staff are looking into it. Please call the Lomé desk.</p>`;
  if (s.status === 'Cancelled') note = `<p class="error">This shipment was <strong>Cancelled</strong>.</p>`;
  return `<ol class="timeline">${items}</ol>${note}`;
}

function trackPage(db, number) {
  let result = '';
  if (number) {
    const s = store.getByTracking(db, number);
    if (!s) {
      result = `<div class="error"><strong>Not found.</strong> We have no shipment with the number “${esc(number)}”. Check the number and try again.</div>`;
    } else {
      result = `<section class="card">
        <h2>${esc(s.tracking)}</h2>
        <p>${esc(s.from_city)} (${esc(ZONES[s.from_zone].label)}) → ${esc(s.to_city)} (${esc(ZONES[s.to_zone].label)})<br>
        ${esc(SERVICES[s.service].label)} · ${s.weight_kg} kg · ${money(s.price_xof)} · Status: <strong>${esc(s.status)}</strong></p>
        ${timelineHtml(db, s)}</section>`;
    }
  }
  const body = `<h1>Track a parcel</h1>
<form class="trackbox" action="/track" method="get">
  <input name="number" placeholder="DVX-2026-XXXXXX" value="${esc(number || '')}" required>
  <button type="submit">Track</button>
</form>${result}`;
  return layout('Track', body, null);
}

function loginPage(error) {
  const body = `<section class="card narrow">
<h1>Staff login</h1>
${error ? `<div class="error">${esc(error)}</div>` : ''}
<form action="/login" method="post" class="stack">
  <label>Username <input name="username" required></label>
  <label>Password <input name="password" type="password" required></label>
  <button type="submit">Log in</button>
</form>
<p class="fine">Demo login: <code>demo</code> / <code>demo1234</code></p></section>`;
  return layout('Staff login', body, null);
}

function adminDashboard(db, user) {
  const counts = store.countsByStatus(db);
  const recent = store.listShipments(db).slice(0, 8);
  const body = `<h1>Staff desk</h1>
<p>Signed in as <strong>${esc(user.username)}</strong> · <a href="/admin/shipments">All shipments</a> · <form class="inline" action="/logout" method="post"><button class="linkbtn" type="submit">Log out</button></form></p>
<div class="cards3">
  <div class="card center"><p class="stat">${counts.Total}</p><p>Total shipments</p></div>
  ${STATUSES.map(st => `<div class="card center"><p class="stat">${counts[st]}</p><p>${esc(st)}</p></div>`).join('')}
</div>
<h2>Recent shipments</h2>
${shipmentTable(recent)}`;
  return layout('Staff desk', body, user);
}

function shipmentTable(rows) {
  if (!rows.length) return '<p>No shipments match.</p>';
  return `<table><thead><tr><th>Tracking</th><th>Route</th><th>Service</th><th>Price</th><th>Status</th><th></th></tr></thead><tbody>
${rows.map(s => `<tr><td><a href="/admin/shipments/${s.id}">${esc(s.tracking)}</a></td>
<td>${esc(s.from_city)} → ${esc(s.to_city)}</td><td>${esc(SERVICES[s.service].label)}</td>
<td>${money(s.price_xof)}</td><td>${esc(s.status)}</td><td><a href="/track?number=${encodeURIComponent(s.tracking)}">Public view</a></td></tr>`).join('')}
</tbody></table>`;
}

function adminList(db, user, query) {
  const rows = store.listShipments(db, { status: query.status || '', q: query.q || '' });
  const body = `<h1>Shipments</h1>
<form class="grid card" method="get" action="/admin/shipments">
  <label>Status <select name="status"><option value="">All statuses</option>
  ${STATUSES.map(st => `<option value="${esc(st)}" ${query.status === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}</select></label>
  <label>Search tracking / phone <input name="q" value="${esc(query.q || '')}"></label>
  <button type="submit">Filter</button>
</form>
${shipmentTable(rows)}`;
  return layout('Shipments', body, user);
}

function adminDetail(db, user, s, message) {
  const events = store.eventsFor(db, s.id);
  const payments = store.paymentsFor(db, s.id);
  const paidTotal = payments.filter(p => p.paid).reduce((a, p) => a + p.amount_xof, 0);
  const lastPipeline = events.filter(e => PIPELINE.includes(e.status)).pop();
  const last = lastPipeline ? lastPipeline.status : 'Booked';
  const allowed = STATUSES.filter(st => canAdvanceFrom(s.status, st, last));
  const body = `<h1>${esc(s.tracking)}</h1>
${message ? `<div class="notice">${esc(message)}</div>` : ''}
<div class="cards2">
<section class="card">
  <h2>Shipment</h2>
  <p><strong>Status:</strong> ${esc(s.status)}<br>
  <strong>Sender:</strong> ${esc(s.sender_name)} · ${esc(s.sender_phone)}<br>
  <strong>Receiver:</strong> ${esc(s.receiver_name)} · ${esc(s.receiver_phone)}<br>
  <strong>Route:</strong> ${esc(s.from_city)} (${esc(ZONES[s.from_zone].label)}) → ${esc(s.to_city)} (${esc(ZONES[s.to_zone].label)})<br>
  <strong>Service:</strong> ${esc(SERVICES[s.service].label)} · <strong>Weight:</strong> ${s.weight_kg} kg<br>
  <strong>Price:</strong> ${money(s.price_xof)}<br>
  <strong>Contents:</strong> ${esc(s.description || '—')}<br>
  <strong>Booked:</strong> ${fmtDate(s.created_at)}</p>
  <h3>Move the shipment</h3>
  ${allowed.length ? `<form action="/admin/shipments/${s.id}/status" method="post" class="row">
    <select name="status">${allowed.map(st => `<option value="${esc(st)}">${esc(st)}</option>`).join('')}</select>
    <button type="submit">Advance status</button></form>`
    : '<p class="fine">This shipment is in a final state — it cannot move again.</p>'}
  <h3>History</h3>
  <ul>${events.map(e => `<li>${esc(e.status)} — ${fmtDate(e.at)}</li>`).join('')}</ul>
</section>
<section class="card">
  <h2>Payments ledger</h2>
  <p class="fine">Records only — this app never processes real payments. It writes down what was paid, by hand, outside the app.</p>
  ${payments.length ? `<table><thead><tr><th>Amount</th><th>Method</th><th>Paid?</th><th>When</th></tr></thead><tbody>
    ${payments.map(p => `<tr><td>${money(p.amount_xof)}</td><td>${esc(p.method)}</td><td>${p.paid ? 'Yes' : 'No'}</td><td>${fmtDate(p.created_at)}</td></tr>`).join('')}
  </tbody></table>` : '<p>No payments recorded yet.</p>'}
  <p>Recorded as paid: <strong>${money(paidTotal)}</strong> of ${money(s.price_xof)}.</p>
  <h3>Record a payment</h3>
  <form action="/admin/shipments/${s.id}/payments" method="post" class="stack">
    <label>Amount (XOF) <input name="amount_xof" type="number" min="1" required></label>
    <label>Method <select name="method">${store.PAYMENT_METHODS.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}</select></label>
    <label>Note <input name="note"></label>
    <label class="check"><input type="checkbox" name="paid" value="1"> Money actually received</label>
    <button type="submit">Record payment</button>
  </form>
</section>
</div>`;
  return layout(s.tracking, body, user);
}

// ----------------------------------------------------------------- server ---
function createServer(dbPath) {
  const db = store.openDb(dbPath || process.env.DB_PATH || path.join(__dirname, 'davilla-express.db'));
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname;
      const cookies = parseCookies(req);
      const user = store.userForSession(db, cookies.sid);
      const needLogin = () => { if (!user) { redirect(res, '/login'); return true; } return false; };

      if (p === '/' && req.method === 'GET') return send(res, 200, homePage(null));

      if (p === '/quote' && req.method === 'GET') {
        try {
          const from = url.searchParams.get('from') || 'local';
          const to = url.searchParams.get('to') || 'national';
          const weight = url.searchParams.get('weight') || '1';
          const price = quote(from, to, weight);
          const msg = `Your price: <strong>${money(price)}</strong> for ${esc(weight)} kg, ${esc(ZONES[from].label)} → ${esc(ZONES[to].label)}. <a href="/book">Book this shipment</a>`;
          return send(res, 200, homePage(msg));
        } catch (e) {
          return send(res, 400, homePage(`<span class="bad">${esc(e.message)}</span>`));
        }
      }

      if (p === '/book' && req.method === 'GET') return send(res, 200, bookPage());
      if (p === '/book' && req.method === 'POST') {
        const form = await readForm(req);
        const errors = store.validateBooking(form);
        if (errors.length) return send(res, 400, bookPage(form, errors));
        const s = store.createShipment(db, form);
        return send(res, 201, bookedPage(s));
      }

      if (p === '/track' && req.method === 'GET') {
        return send(res, 200, trackPage(db, url.searchParams.get('number') || ''));
      }

      if (p === '/login' && req.method === 'GET') return send(res, 200, loginPage(null));
      if (p === '/login' && req.method === 'POST') {
        const form = await readForm(req);
        const found = store.authenticate(db, form.username || '', form.password || '');
        if (!found) return send(res, 401, loginPage('Wrong username or password.'));
        const token = store.createSession(db, found.id);
        res.writeHead(302, { Location: '/admin', 'Set-Cookie': `sid=${token}; HttpOnly; Path=/; SameSite=Lax` });
        return res.end();
      }
      if (p === '/logout' && req.method === 'POST') {
        store.deleteSession(db, cookies.sid);
        res.writeHead(302, { Location: '/', 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' });
        return res.end();
      }

      if (p === '/admin' && req.method === 'GET') {
        if (needLogin()) return;
        return send(res, 200, adminDashboard(db, user));
      }
      if (p === '/admin/shipments' && req.method === 'GET') {
        if (needLogin()) return;
        return send(res, 200, adminList(db, user, { status: url.searchParams.get('status') || '', q: url.searchParams.get('q') || '' }));
      }
      const detailMatch = p.match(/^\/admin\/shipments\/(\d+)$/);
      if (detailMatch && req.method === 'GET') {
        if (needLogin()) return;
        const s = store.getShipment(db, Number(detailMatch[1]));
        if (!s) return send(res, 404, layout('Not found', '<h1>Shipment not found</h1>', user));
        return send(res, 200, adminDetail(db, user, s, url.searchParams.get('msg') || ''));
      }
      const statusMatch = p.match(/^\/admin\/shipments\/(\d+)\/status$/);
      if (statusMatch && req.method === 'POST') {
        if (needLogin()) return;
        const form = await readForm(req);
        try {
          store.advanceStatus(db, Number(statusMatch[1]), form.status);
          return redirect(res, `/admin/shipments/${statusMatch[1]}?msg=${encodeURIComponent('Status updated to ' + form.status)}`);
        } catch (e) {
          const s = store.getShipment(db, Number(statusMatch[1]));
          return send(res, 400, adminDetail(db, user, s, e.message));
        }
      }
      const payMatch = p.match(/^\/admin\/shipments\/(\d+)\/payments$/);
      if (payMatch && req.method === 'POST') {
        if (needLogin()) return;
        const form = await readForm(req);
        try {
          store.addPayment(db, Number(payMatch[1]), { amount_xof: form.amount_xof, method: form.method, paid: form.paid === '1', note: form.note });
          return redirect(res, `/admin/shipments/${payMatch[1]}?msg=${encodeURIComponent('Payment recorded')}`);
        } catch (e) {
          const s = store.getShipment(db, Number(payMatch[1]));
          return send(res, 400, adminDetail(db, user, s, e.message));
        }
      }

      return send(res, 404, layout('Not found', '<h1>Page not found</h1><p><a href="/">Go home</a></p>', user));
    } catch (err) {
      return send(res, 500, layout('Error', `<h1>Something went wrong</h1><p>${esc(err.message)}</p>`, null));
    }
  });
  server.db = db;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createServer().listen(port, () => console.log(`Davilla Express running at http://localhost:${port}`));
}

module.exports = { createServer };
