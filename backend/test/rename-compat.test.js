'use strict';
// Installations from before the rename (Fotobox -> Photobox) keep working.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'src');
const run = (code, env) => execFileSync(process.execPath, ['-e', code], {
  env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
});

test('old FOTOBOX_* variables still apply, the new name wins', () => {
  const out = run(`const c = require(${JSON.stringify(path.join(SRC, 'config'))}); console.log(JSON.stringify([c.port, c.publicUrl]))`,
    { FOTOBOX_PORT: '4001', FOTOBOX_PUBLIC_URL: 'https://old.example.org', PHOTOBOX_PUBLIC_URL: 'https://new.example.org' });
  assert.deepStrictEqual(JSON.parse(out), [4001, 'https://new.example.org']);
});

test('an empty PHOTOBOX_* variable does not hide the old value', () => {
  const out = run(`console.log(require(${JSON.stringify(path.join(SRC, 'config'))}).port)`, { FOTOBOX_PORT: '4002', PHOTOBOX_PORT: '' });
  assert.strictEqual(out.trim(), '4002');
});

test('image defaults do not hide old FOTOBOX_* values', () => {
  const code = `const c = require(${JSON.stringify(path.join(SRC, 'config'))}); console.log(JSON.stringify([c.dataDir, c.port, c.printMode]))`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-defaults-'));
  const defaults = `PHOTOBOX_DATA_DIR=${dir}/image PHOTOBOX_PORT=3000 PHOTOBOX_PRINT_MODE=ipp`;
  try {
    assert.deepStrictEqual(JSON.parse(run(code, { PHOTOBOX_DEFAULTS: defaults })), [`${dir}/image`, 3000, 'ipp']);
    assert.deepStrictEqual(JSON.parse(run(code, { PHOTOBOX_DEFAULTS: defaults, FOTOBOX_DATA_DIR: `${dir}/old`, FOTOBOX_PORT: '4003' })), [`${dir}/old`, 4003, 'ipp']);
    assert.deepStrictEqual(JSON.parse(run(code, { PHOTOBOX_DEFAULTS: defaults, PHOTOBOX_PORT: '4004' })), [`${dir}/image`, 4004, 'ipp']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cancelling a job sent before the rename retries with the old IPP user name', async () => {
  const http = require('http');
  const ipp = require('../src/ipp');
  const users = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const user = Buffer.concat(chunks).includes(Buffer.from('fotobox')) ? 'fotobox' : 'photobox';
      users.push(user);
      const status = user === 'fotobox' ? 0x0000 : 0x0401; // only the owner may cancel; refusal still comes as HTTP 200
      const head = Buffer.from([0x02, 0x00, status >> 8, status & 0xff, 0x00, 0x00, 0x00, 0x01, 0x03]);
      res.writeHead(200, { 'Content-Type': 'application/ipp' });
      res.end(head);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await ipp.cancelJob(`127.0.0.1:${srv.address().port}`, 7);
    assert.deepStrictEqual(users, ['photobox', 'fotobox']);
  } finally { srv.close(); }
});

test('an existing fotobox.db is used instead of creating a new database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-legacy-'));
  run(`const { db } = require(${JSON.stringify(path.join(SRC, 'db'))}); db.prepare("CREATE TABLE marker (x)").run(); db.close()`, { PHOTOBOX_DATA_DIR: dir });
  fs.renameSync(path.join(dir, 'photobox.db'), path.join(dir, 'fotobox.db'));
  for (const s of ['-wal', '-shm']) if (fs.existsSync(path.join(dir, 'photobox.db' + s))) fs.renameSync(path.join(dir, 'photobox.db' + s), path.join(dir, 'fotobox.db' + s));
  const out = run(`const { db } = require(${JSON.stringify(path.join(SRC, 'db'))}); console.log(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'marker'").get().c)`, { PHOTOBOX_DATA_DIR: dir });
  assert.strictEqual(out.trim(), '1');
  assert.ok(!fs.existsSync(path.join(dir, 'photobox.db')));
});

test('changing admin requests accept the old X-Fotobox header', () => {
  process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-hdr-'));
  const { requireRole } = require('../src/auth');
  const check = (headers) => {
    let status = 200;
    const req = { method: 'POST', user: { role: 'admin' }, get: (n) => headers[n.toLowerCase()] };
    const res = { status(s) { status = s; return this; }, json() { return this; } };
    let passed = false;
    requireRole('admin')(req, res, () => { passed = true; });
    return passed ? 200 : status;
  };
  assert.strictEqual(check({ 'x-photobox': '1' }), 200);
  assert.strictEqual(check({ 'x-fotobox': '1' }), 200);
  assert.strictEqual(check({}), 403);
});
