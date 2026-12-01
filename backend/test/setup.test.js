'use strict';
// First-use installer against the real server: only with the code from the log, only once, never without a way in.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { startServer } = require('./helpers/server');

const outside = '203.0.113.50';

test('a new installation: setup only with the code, refuses to finish without a way in, then closes', async () => {
  const srv = await startServer({}, { prefix: 'photobox-setup-' });
  try {
    assert.deepStrictEqual((await srv.call('GET', '/api/v1/setup')).body, { pending: true });
    assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.setup, true);
    const code = fs.readFileSync(path.join(srv.dir, 'setup.code'), 'utf8').trim();
    assert.match(code, /^[A-Z0-9]{12}$/);
    assert.strictEqual(fs.statSync(path.join(srv.dir, 'setup.code')).mode & 0o077, 0, 'readable only by the service');
    assert.match(srv.output(), new RegExp(`#/setup\\?code=${code}`), 'the code is in the log');
    // Wrong or missing code
    for (const c of [undefined, '', 'AAAAAAAAAAAA', code.slice(0, 11), code + 'X']) {
      assert.strictEqual((await srv.call('POST', '/api/v1/setup/check', { body: { code: c }, from: outside })).status, 403, String(c));
    }
    assert.strictEqual((await srv.call('POST', '/api/v1/setup', { body: { code: 'WRONG', password: 'x'.repeat(20) }, from: outside })).status, 403);
    const check = await srv.call('POST', '/api/v1/setup/check', { body: { code: code.toLowerCase() } });
    assert.strictEqual(check.status, 200, 'the code is not case-sensitive');
    assert.deepStrictEqual([check.body.lan, check.body.localAdmin.enabled, check.body.features.print], [true, false, true]);
    // Without password and without sign-in: refused, nothing finished
    let r = await srv.call('POST', '/api/v1/setup', { body: { code, language: 'de' } });
    assert.deepStrictEqual([r.status, /nobody can reach/.test(r.body.error)], [400, true]);
    r = await srv.call('POST', '/api/v1/setup', { body: { code, password: 'short' } });
    assert.match(r.body.error, /at least 10/);
    r = await srv.call('POST', '/api/v1/setup', { body: { code, oidc: { provider: 'oidc', issuer: 'http://id.example.org', clientId: 'x' } } });
    assert.match(r.body.error, /https/);
    assert.strictEqual((await srv.call('GET', '/api/v1/setup')).body.pending, true);
    // Valid: password, language, party name, features, from the home network -> signed in
    const password = crypto.randomBytes(12).toString('base64url');
    r = await srv.call('POST', '/api/v1/setup', { body: { code, password, language: 'de', partyName: 'Housewarming', features: { mail: false, print: true, box: true } } });
    assert.deepStrictEqual([r.status, r.body.next], [200, 'admin']);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/settings', { cookie })).body.language, 'de');
    const info = (await srv.call('GET', '/api/v1/info')).body;
    assert.deepStrictEqual([info.setup, info.party.name, info.mail, info.login.emergency], [false, 'Housewarming', false, true]);
    assert.ok(!fs.existsSync(path.join(srv.dir, 'setup.code')), 'the code is gone');
    // Closed for good
    assert.strictEqual((await srv.call('POST', '/api/v1/setup/check', { body: { code } })).status, 404);
    assert.strictEqual((await srv.call('POST', '/api/v1/setup', { body: { code, password: 'y'.repeat(20) } })).status, 404);
    // The password works for the local admin, only in the home network
    assert.strictEqual((await srv.call('POST', '/api/v1/auth/emergency', { body: { password } })).status, 200);
    assert.strictEqual((await srv.call('POST', '/api/v1/auth/emergency', { body: { password }, from: outside })).status, 403);
    assert.ok(!JSON.stringify((await srv.call('GET', '/api/v1/admin/settings', { cookie })).body).includes('scrypt'), 'no hash in the settings');
    // Removing the local password is refused while there is no other sign-in
    assert.strictEqual((await srv.call('DELETE', '/api/v1/admin/local-admin', { cookie })).status, 400);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/local-admin', { cookie, body: { password: 'short' } })).status, 400);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/local-admin', { cookie, body: { password: password + '!' } })).body.enabled, true);
  } finally { srv.stop(); }
});

test('from outside the home network the setup finishes without signing in', async () => {
  const srv = await startServer({}, { prefix: 'photobox-setup-out-' });
  try {
    const code = fs.readFileSync(path.join(srv.dir, 'setup.code'), 'utf8').trim();
    const r = await srv.call('POST', '/api/v1/setup', { body: { code, password: crypto.randomBytes(12).toString('base64url') }, from: outside });
    assert.deepStrictEqual([r.status, r.body.next, r.headers.get('set-cookie')], [200, 'anmelden', null]);
  } finally { srv.stop(); }
});

test('existing installations and PHOTOBOX_SETUP=0 never show the installer', async () => {
  // Data folder of an older version: a database with a log entry
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-setup-old-'));
  const first = await startServer({ PHOTOBOX_SETUP: '0' }, { dataDir: dir });
  assert.strictEqual((await first.call('GET', '/api/v1/setup')).body.pending, false);
  first.stop();
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-setup-old2-'));
  const db = new Database(path.join(dir2, 'photobox.db'));
  db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, party_id TEXT, device_id TEXT, actor TEXT, ip TEXT, action TEXT NOT NULL, photo_id TEXT, detail TEXT)');
  db.prepare("INSERT INTO events (at, action) VALUES (?, 'party')").run(Date.now());
  db.close();
  const old = await startServer({}, { dataDir: dir2 });
  try {
    assert.strictEqual((await old.call('GET', '/api/v1/setup')).body.pending, false);
    assert.strictEqual((await old.call('GET', '/api/v1/info')).body.setup, false);
    assert.ok(!fs.existsSync(path.join(dir2, 'setup.code')));
  } finally { old.stop(); }
});
