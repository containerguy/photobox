'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fbsec-'));
const auth = require('../src/auth');
const sec = require('../src/security');

test('Password hash', () => {
  const h = auth.hashPassword('a long password');
  assert.ok(auth.verifyPassword('a long password', h));
  assert.ok(!auth.verifyPassword('wrong', h));
  assert.ok(!auth.verifyPassword('x', 'scrypt$00$abcd')); // a broken hash does not crash
  assert.ok(!auth.verifyPassword('x', ''));
});
test('Mail addresses', () => {
  assert.ok(sec.validEmail('anna@example.org'));
  for (const bad of ['anna@example', 'a b@example.org', 'anna@example.org\r\nBcc: x@y.de', 'anna@example.org,x@y.de', '<a@b.de>']) assert.ok(!sec.validEmail(bad), bad);
});
test('Signed links', () => {
  const id = 'a'.repeat(24);
  const url = new URL('http://x' + sec.signedFileUrl(id, 'print'));
  const exp = url.searchParams.get('exp'); const sig = url.searchParams.get('sig');
  assert.ok(sec.checkFileSig(id, 'print', exp, sig));
  assert.ok(!sec.checkFileSig(id, 'orig', exp, sig));
  assert.ok(!sec.checkFileSig('b'.repeat(24), 'print', exp, sig));
  assert.ok(!sec.checkFileSig(id, 'print', String(Number(exp) + 1), sig));
  assert.ok(!sec.checkFileSig(id, 'print', '1', sec.sign(`file|${id}|print|1`))); // expired
});
test('Rate limit', () => {
  for (let i = 0; i < 3; i++) assert.ok(sec.hit('t', 3, 60000));
  assert.ok(!sec.hit('t', 3, 60000));
});

test('Every response forbids indexing by search engines and archives and sends no referrer', () => {
  const { securityHeaders } = require('../src/security');
  const headers = {};
  securityHeaders({ secure: true }, { setHeader: (k, v) => { headers[k] = v; } }, () => {});
  assert.match(headers['X-Robots-Tag'], /noindex/);
  assert.match(headers['X-Robots-Tag'], /nofollow/);
  assert.match(headers['X-Robots-Tag'], /noarchive/);
  assert.strictEqual(headers['Referrer-Policy'], 'no-referrer');
});
