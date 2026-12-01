'use strict';
// Fixed code: always leads to the active party, can be switched off and regenerated.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-fixed-'));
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
  const r = await fetch(`${base}/devices/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Photobox': '1', ...(token ? { Authorization: `Device ${token}` } : {}) }, body: JSON.stringify({ code }) });
  return { status: r.status, body: await r.json() };
};
const partyOf = (token) => db.prepare('SELECT party_id FROM devices WHERE id = ?').get(token.split('.')[0]).party_id;
const FIXED = 'FST-222';

test('Switched off, the fixed code does not work', async () => {
  settings.setInternal('fixedCode', FIXED);
  assert.strictEqual((await join(FIXED)).status, 404);
});

test('Switched on, it leads to the active party, also after the party changes', async () => {
  settings.update({ fixedCodeEnabled: true });
  const first = activeParty();
  let r = await join('fst222');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(partyOf(r.body.token), first.id);
  // A new party becomes active: the same code now leads there
  db.prepare('UPDATE parties SET active = 0').run();
  const id = newId(8);
  db.prepare('INSERT INTO parties (id,name,date_label,code,guest_open,active,created_at) VALUES (?,?,?,?,1,1,?)').run(id, 'New Year', '', newPartyCode(), now());
  r = await join(FIXED);
  assert.strictEqual(partyOf(r.body.token), id);
  assert.match(db.prepare("SELECT detail FROM events WHERE action = 'beigetreten' ORDER BY rowid DESC LIMIT 1").get().detail, /fixed code/);
});

test('Without an open party there is a friendly refusal', async () => {
  db.prepare('UPDATE parties SET guest_open = 0 WHERE active = 1').run();
  let r = await join(FIXED);
  assert.deepStrictEqual([r.status, r.body.code], [403, 'party_closed']);
  assert.match(r.body.error, /No party is running right now/);
  db.prepare('UPDATE parties SET guest_open = 1, active = 0').run();
  r = await join(FIXED);
  assert.strictEqual(r.status, 403);
  db.prepare('UPDATE parties SET active = 1 WHERE name = ?').run('New Year');
});

test('The fixed code cannot be set via the settings, a new code invalidates the old one', async () => {
  settings.update({ fixedCode: 'AAA-AAA' });
  assert.strictEqual(settings.get('fixedCode'), FIXED);
  settings.setInternal('fixedCode', 'NEW-333');
  assert.strictEqual((await join(FIXED)).status, 404);
  assert.strictEqual((await join('NEW-333')).status, 200);
  // The party code itself still works
  assert.strictEqual((await join(activeParty().code)).status, 200);
});
