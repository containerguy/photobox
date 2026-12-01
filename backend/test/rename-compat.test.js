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
