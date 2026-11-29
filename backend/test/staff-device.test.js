'use strict';
// Angemeldete Admins und Helfer brauchen auf ihrem Gerät keinen Code, solange die Anmeldung gilt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-staff-'));
const { db, now, activeParty } = require('../src/db');
const { readSession, readDevice } = require('../src/auth');

const app = express();
app.use(express.json());
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
app.use(readSession);
app.use(readDevice);
app.use(require('../src/routes/public'));
const server = http.createServer(app);
let base;
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Anmeldung wie nach dem Entra-Login: Zeile in sessions plus Cookie
function login(name, role = 'admin') {
  const sid = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO sessions (id_hash,user,name,role,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(sha(sid), `${name}@example.org`, name, role, now(), now() + 3600_000);
  return { cookie: `fb_session=${sid}`, end: () => db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(sid)) };
}
async function call(method, url, { cookie, token, body } = {}) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Fotobox': '1', ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Device ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}
const devices = () => db.prepare('SELECT COUNT(*) AS c FROM devices').get().c;

test('Ohne Anmeldung bleibt alles beim Alten: kein Beitritt und keine Kopplung ohne Code', async () => {
  assert.strictEqual((await call('POST', '/devices/join', { body: {} })).status, 400);
  assert.strictEqual((await call('POST', '/devices/pair', { body: {} })).status, 400);
  assert.strictEqual(devices(), 0);
});

test('Angemeldet: Gästeseite ohne Code, auch bei gesperrtem Gäste-Zugang, ohne Limits', async () => {
  const s = login('Ada');
  db.prepare('UPDATE parties SET guest_open = 0').run();
  const j = await call('POST', '/devices/join', { cookie: s.cookie, body: {} });
  assert.strictEqual(j.status, 200);
  assert.match(j.body.device.name, /· Ada$/);
  const info = await call('GET', '/info', { cookie: s.cookie, token: j.body.token });
  assert.deepStrictEqual([info.body.device.kind, info.body.device.staff, info.body.party.open], ['gast', true, true]);
  // Name setzen braucht ein Gäste-Gerät: klappt trotz gesperrtem Zugang
  assert.strictEqual((await call('PUT', '/devices/me/name', { cookie: s.cookie, token: j.body.token, body: { name: 'Ada' } })).status, 200);
  db.prepare('UPDATE parties SET guest_open = 1').run();
  s.end();
});

test('Das Gerät gilt nur mit genau dieser Anmeldung', async () => {
  const s = login('Bea');
  const j = await call('POST', '/devices/join', { cookie: s.cookie, body: {} });
  const ok = await call('GET', '/info', { cookie: s.cookie, token: j.body.token });
  assert.strictEqual(ok.body.device.staff, true);
  // Schlüssel allein, ohne Anmeldung: kein Gerät
  assert.strictEqual((await call('GET', '/info', { token: j.body.token })).body.device, null);
  // Fremde Anmeldung mit diesem Schlüssel: kein Gerät
  const other = login('Cem', 'helfer');
  assert.strictEqual((await call('GET', '/info', { cookie: other.cookie, token: j.body.token })).body.device, null);
  // Abgemeldet oder abgelaufen: kein Gerät mehr, der Code wird wieder gebraucht
  s.end();
  assert.strictEqual((await call('GET', '/info', { cookie: s.cookie, token: j.body.token })).body.device, null);
  assert.strictEqual((await call('POST', '/devices/join', { cookie: s.cookie, body: {} })).status, 400);
  assert.strictEqual((await call('PUT', '/devices/me/name', { cookie: s.cookie, token: j.body.token, body: { name: 'x' } })).status, 401);
  other.end();
});

test('Box ohne Kopplungscode, und beim Wechsel zwischen Gästeseite und Box entstehen keine neuen Geräte', async () => {
  const s = login('Dia', 'helfer');
  const before = devices();
  const b1 = await call('POST', '/devices/pair', { cookie: s.cookie, body: {} });
  assert.strictEqual(b1.status, 200);
  assert.strictEqual((await call('GET', '/info', { cookie: s.cookie, token: b1.body.token })).body.device.kind, 'box');
  const g1 = await call('POST', '/devices/join', { cookie: s.cookie, body: {} });
  const b2 = await call('POST', '/devices/pair', { cookie: s.cookie, body: {} });
  const g2 = await call('POST', '/devices/join', { cookie: s.cookie, body: {} });
  assert.strictEqual(devices(), before + 2, 'ein Box- und ein Gäste-Gerät pro Anmeldung');
  assert.notStrictEqual(b1.body.token, b2.body.token);
  // Der alte Schlüssel gilt nach dem erneuten Öffnen nicht mehr, der neue schon
  assert.strictEqual((await call('GET', '/info', { cookie: s.cookie, token: g1.body.token })).body.device, null);
  assert.strictEqual((await call('GET', '/info', { cookie: s.cookie, token: g2.body.token })).body.device.kind, 'gast');
  s.end();
});

test('Mit Code läuft der Beitritt für Angemeldete wie für alle anderen', async () => {
  const s = login('Eli');
  const j = await call('POST', '/devices/join', { cookie: s.cookie, body: { code: activeParty().code } });
  assert.strictEqual(j.status, 200);
  assert.strictEqual((await call('GET', '/info', { token: j.body.token })).body.device.staff, false);
  s.end();
});

test('Keine Bremse für Angemeldete beim Fotografieren, Drucken und Verschicken, wohl aber bei Anmeldung und Codes', () => {
  const { limit } = require('../src/security');
  const run = (name, user, n) => {
    let passed = 0;
    const mw = limit(name, 2, 60_000);
    for (let i = 0; i < n; i++) mw({ ip: `10.9.9.${name.length}`, user }, { status: () => ({ json: () => {} }) }, () => { passed += 1; });
    return passed;
  };
  const admin = { role: 'admin' };
  assert.strictEqual(run('upload', admin, 6), 6);
  assert.strictEqual(run('print', { role: 'helfer' }, 6), 6);
  assert.strictEqual(run('mail', null, 6), 2, 'Gäste bleiben begrenzt');
  assert.strictEqual(run('emergency', admin, 6), 2, 'Notfall-Zugang bleibt für alle begrenzt');
  assert.strictEqual(run('join', admin, 6), 2);
});

test('Angemeldet mit einem Gerät, das früher per Code beigetreten ist: keine Limits, keine Anzeige, auch bei gesperrtem Zugang', async () => {
  const party = activeParty();
  const j = await call('POST', '/devices/join', { body: { code: party.code } });
  assert.strictEqual(j.status, 200);
  const id = j.body.token.split('.')[0];
  db.prepare('UPDATE devices SET prints_used = 99, mails_used = 99 WHERE id = ?').run(id);
  // Ohne Anmeldung: ganz normaler Gast mit verbrauchtem Limit
  let info = await call('GET', '/info', { token: j.body.token });
  assert.deepStrictEqual([info.body.device.staff, info.body.device.printsUsed], [false, 99]);
  const s = login('Zoë');
  db.prepare('UPDATE sessions SET given = ? WHERE name = ?').run('Zoë', 'Zoë');
  info = await call('GET', '/info', { cookie: s.cookie, token: j.body.token });
  assert.deepStrictEqual([info.body.device.staff, info.body.device.printsUsed, info.body.device.mailsUsed, info.body.user.given], [true, 0, 0, 'Zoë']);
  db.prepare('UPDATE parties SET guest_open = 0').run();
  try {
    info = await call('GET', '/info', { cookie: s.cookie, token: j.body.token });
    assert.strictEqual(info.body.party.open, true);
    assert.strictEqual((await call('PUT', '/devices/me/name', { cookie: s.cookie, token: j.body.token, body: { name: 'Zoë' } })).status, 200);
    assert.strictEqual((await call('PUT', '/devices/me/name', { token: j.body.token, body: { name: 'x' } })).status, 403, 'ohne Anmeldung bleibt der Zugang zu');
  } finally { db.prepare('UPDATE parties SET guest_open = 1').run(); }
  s.end();
  info = await call('GET', '/info', { token: j.body.token });
  assert.deepStrictEqual([info.body.device.staff, info.body.device.printsUsed], [false, 99], 'nach der Abmeldung gelten die Limits wieder');
});

test('Der gemerkte Name wandert beim Beitritt ohne Code mit', async () => {
  const s = login('Grace');
  const j = await call('POST', '/devices/join', { cookie: s.cookie, body: { name: 'Grace <b>' } });
  assert.strictEqual(j.body.device.nick, 'Grace b');
  s.end();
});

test('Vorname aus der Anmeldung', () => {
  const { firstName } = require('../src/auth');
  assert.strictEqual(firstName({ given_name: ' Zoë ', name: 'Doe, Zoë' }), 'Zoë');
  assert.strictEqual(firstName({ name: 'Zoë Doe' }), 'Zoë');
  assert.strictEqual(firstName({ name: 'Doe, Zoë Maria' }), 'Zoë');
  assert.strictEqual(firstName({ name: 'zoe@example.org' }), '');
  assert.strictEqual(firstName({ name: '<script>' }), 'script');
  assert.strictEqual(firstName({}), '');
});
