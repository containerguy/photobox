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

test('the installer also sets address, home network, time zone, printer and backup; no .env needed', async () => {
  const srv = await startServer({ PHOTOBOX_PUBLIC_URL: '' }, { prefix: 'photobox-setup-srv-' });
  try {
    const code = fs.readFileSync(path.join(srv.dir, 'setup.code'), 'utf8').trim();
    const check = (await srv.call('POST', '/api/v1/setup/check', { body: { code } })).body;
    assert.deepStrictEqual(check.server.fixed, [], 'nothing comes from the environment');
    // Invalid values are refused and nothing is finished
    for (const server of [{ publicUrl: 'ftp://x' }, { lanNetworks: '192.168.1.0/99' }, { trustProxy: 'everyone' }, { timezone: 'Mars/Base' }]) {
      const r = await srv.call('POST', '/api/v1/setup', { body: { code, password: 'p'.repeat(12), server } });
      assert.strictEqual(r.status, 400, JSON.stringify(server));
    }
    // A refused request changes nothing: a home network without the own address, a bad sender, a bad port
    for (const extra of [{ server: { lanNetworks: '192.168.50.0/24' } }, { server: { timezone: 'UTC' }, mail: { host: 'smtp.example.net', from: 'nope' } }, { mail: { host: 'smtp.example.net', port: 70000 } }]) {
      const r = await srv.call('POST', '/api/v1/setup', { body: { code, password: 'p'.repeat(12), ...extra } });
      assert.strictEqual(r.status, 400, JSON.stringify(extra));
    }
    assert.ok(!fs.existsSync(path.join(srv.dir, 'server.json')), 'nothing saved');
    assert.strictEqual((await srv.call('GET', '/api/v1/setup')).body.pending, true);
    // Printer check in the dry run
    assert.strictEqual((await srv.call('POST', '/api/v1/setup/printer', { body: { code, host: 'not a host!' } })).status, 400);
    assert.strictEqual((await srv.call('POST', '/api/v1/setup/printer', { body: { code, host: '192.168.50.20' } })).body.ok, true);
    const password = crypto.randomBytes(12).toString('base64url');
    const r = await srv.call('POST', '/api/v1/setup', { body: {
      code, password,
      server: { publicUrl: 'https://party.example.net/', lanNetworks: '127.0.0.0/8, ::1/128, 192.168.50.0/24', timezone: 'Europe/Vienna', trustProxy: 'loopback' },
      printer: { host: '192.168.50.20', name: 'SELPHY' },
      backup: { provider: 's3', endpoint: 'https://s3.example.net', region: 'eu-central-1', bucket: 'party-photos', accessKeyId: 'AKTEST', secretAccessKey: crypto.randomBytes(16).toString('hex') },
    } });
    assert.deepStrictEqual([r.status, r.body.next], [200, 'admin'], JSON.stringify(r.body));
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const server = (await srv.call('GET', '/api/v1/admin/server', { cookie })).body;
    assert.deepStrictEqual([server.publicUrl, server.timezone, server.trustProxy, server.lanNetworks], ['https://party.example.net', 'Europe/Vienna', 'loopback', '127.0.0.0/8, ::1/128, 192.168.50.0/24']);
    const saved = path.join(srv.dir, 'server.json');
    assert.strictEqual(fs.statSync(saved).mode & 0o077, 0, 'readable only by the service');
    // The new address applies right away (sign-in redirect), the new home network too
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/login', { cookie })).body.redirectUri, 'https://party.example.net/api/v1/auth/callback');
    assert.strictEqual((await srv.call('POST', '/api/v1/auth/emergency', { body: { password }, from: '192.168.50.7' })).status, 200);
    assert.strictEqual((await srv.call('POST', '/api/v1/auth/emergency', { body: { password }, from: '192.168.1.7' })).status, 403, 'other private networks no longer count');
    const printers = (await srv.call('GET', '/api/v1/admin/printers', { cookie })).body;
    assert.deepStrictEqual(printers.ippPrinters.map((p) => [p.name, p.uri]), [['SELPHY', 'ipp://192.168.50.20/ipp/print']]);
    assert.strictEqual(printers.activePrinterId, printers.ippPrinters[0].id);
    const s3 = (await srv.call('GET', '/api/v1/admin/s3', { cookie })).body;
    assert.deepStrictEqual([s3.config.enabled, s3.config.bucket, s3.config.secretSet], [true, 'party-photos', true]);
    assert.ok(!fs.readFileSync(saved, 'utf8').includes('secret'), 'no secrets in server.json');
    // Admin area: change, invalid values refused
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/server', { cookie, body: { lanNetworks: 'nonsense' } })).status, 400);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/server', { cookie, body: { timezone: 'Europe/Berlin' } })).body.timezone, 'Europe/Berlin');
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/server', { from: '203.0.113.9', body: { timezone: 'UTC' } })).status, 401);
    // Signed in with the local password: a home network without the own address is refused
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/server', { cookie, body: { lanNetworks: '10.0.0.0/8' } })).status, 400);
    // A new local password ends the other local sessions
    const other = (await srv.call('POST', '/api/v1/auth/emergency', { body: { password } })).headers.get('set-cookie').split(';')[0];
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/settings', { cookie: other })).status, 200);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/local-admin', { cookie, body: { password: password + '-new' } })).status, 200);
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/settings', { cookie: other })).status, 401);
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/settings', { cookie })).status, 200, 'the own session stays');
  } finally { srv.stop(); }
  // Values from the environment win and are marked fixed
  // The example value from .env.example counts as not set
  const example = await startServer({ PHOTOBOX_PUBLIC_URL: 'https://photobox.example.org', PHOTOBOX_TRUST_PROXY: 'loopback, uniquelocal' }, { prefix: 'photobox-setup-ex-' });
  try {
    const code = fs.readFileSync(path.join(example.dir, 'setup.code'), 'utf8').trim();
    assert.deepStrictEqual((await example.call('POST', '/api/v1/setup/check', { body: { code } })).body.server.fixed, []);
    assert.match(example.output(), /http:\/\/<this server>:\d+\/#\/setup\?code=/);
    assert.doesNotMatch(example.output(), /Open https:\/\/photobox\.example\.org/);
  } finally { example.stop(); }
  const env = await startServer({ PHOTOBOX_TZ: 'Europe/Berlin' }, { prefix: 'photobox-setup-env-' });
  try {
    const code = fs.readFileSync(path.join(env.dir, 'setup.code'), 'utf8').trim();
    const check = (await env.call('POST', '/api/v1/setup/check', { body: { code } })).body;
    assert.deepStrictEqual(check.server.fixed.sort(), ['publicUrl', 'timezone']);
    const r = await env.call('POST', '/api/v1/setup', { body: { code, password: crypto.randomBytes(12).toString('base64url'), server: { publicUrl: 'https://other.example.net', timezone: 'UTC' } } });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const server = (await env.call('GET', '/api/v1/admin/server', { cookie })).body;
    assert.deepStrictEqual([server.publicUrl, server.timezone], [env.base, 'Europe/Berlin']);
  } finally { env.stop(); }
});
