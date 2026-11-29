'use strict';
// Fester Code: führt immer zur aktiven Party, lässt sich abschalten und neu erzeugen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-fest-'));
const settings = require('../src/settings');
const { db, now, newId, newPartyCode, activeParty } = require('../src/db');
const { readDevice } = require('../src/auth');

const app = express();
app.use(express.json());
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
app.use(readDevice);
app.use(require('../src/routes/public'));
const server = http.createServer(app);
let base;
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const join = async (code, token) => {
  const r = await fetch(`${base}/devices/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fotobox': '1', ...(token ? { Authorization: `Device ${token}` } : {}) }, body: JSON.stringify({ code }) });
  return { status: r.status, body: await r.json() };
};
const partyOf = (token) => db.prepare('SELECT party_id FROM devices WHERE id = ?').get(token.split('.')[0]).party_id;
const FEST = 'FST-222';

test('Ausgeschaltet gilt der feste Code nicht', async () => {
  settings.setInternal('fixedCode', FEST);
  assert.strictEqual((await join(FEST)).status, 404);
});

test('Eingeschaltet führt er zur aktiven Party, auch nach einem Wechsel der Party', async () => {
  settings.update({ fixedCodeEnabled: true });
  const first = activeParty();
  let r = await join('fst222');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(partyOf(r.body.token), first.id);
  // Neue Party wird aktiv: derselbe Code führt jetzt dorthin
  db.prepare('UPDATE parties SET active = 0').run();
  const id = newId(8);
  db.prepare('INSERT INTO parties (id,name,date_label,code,guest_open,active,created_at) VALUES (?,?,?,?,1,1,?)').run(id, 'Silvester', '', newPartyCode(), now());
  r = await join(FEST);
  assert.strictEqual(partyOf(r.body.token), id);
  assert.match(db.prepare("SELECT detail FROM events WHERE action = 'beigetreten' ORDER BY rowid DESC LIMIT 1").get().detail, /festen Code/);
});

test('Ohne offene Party gibt es eine freundliche Absage', async () => {
  db.prepare('UPDATE parties SET guest_open = 0 WHERE active = 1').run();
  let r = await join(FEST);
  assert.deepStrictEqual([r.status, r.body.code], [403, 'party_closed']);
  assert.match(r.body.error, /Gerade läuft keine Party/);
  db.prepare('UPDATE parties SET guest_open = 1, active = 0').run();
  r = await join(FEST);
  assert.strictEqual(r.status, 403);
  db.prepare('UPDATE parties SET active = 1 WHERE name = ?').run('Silvester');
});

test('Der feste Code lässt sich nicht über die Einstellungen setzen, ein neuer Code macht den alten ungültig', async () => {
  settings.update({ fixedCode: 'AAA-AAA' });
  assert.strictEqual(settings.get('fixedCode'), FEST);
  settings.setInternal('fixedCode', 'NEU-333');
  assert.strictEqual((await join(FEST)).status, 404);
  assert.strictEqual((await join('NEU-333')).status, 200);
  // Der Party-Code selbst gilt weiter
  assert.strictEqual((await join(activeParty().code)).status, 200);
});
