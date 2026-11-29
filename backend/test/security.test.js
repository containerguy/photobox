'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fbsec-'));
const auth = require('../src/auth');
const sec = require('../src/security');

test('Passwort-Hash', () => {
  const h = auth.hashPassword('ein langes Passwort');
  assert.ok(auth.verifyPassword('ein langes Passwort', h));
  assert.ok(!auth.verifyPassword('falsch', h));
  assert.ok(!auth.verifyPassword('x', 'scrypt$00$abcd')); // kaputter Hash führt nicht zum Absturz
  assert.ok(!auth.verifyPassword('x', ''));
});
test('Mailadressen', () => {
  assert.ok(sec.validEmail('anna@example.org'));
  for (const bad of ['anna@example', 'a b@example.org', 'anna@example.org\r\nBcc: x@y.de', 'anna@example.org,x@y.de', '<a@b.de>']) assert.ok(!sec.validEmail(bad), bad);
});
test('signierte Links', () => {
  const id = 'a'.repeat(24);
  const url = new URL('http://x' + sec.signedFileUrl(id, 'print'));
  const exp = url.searchParams.get('exp'); const sig = url.searchParams.get('sig');
  assert.ok(sec.checkFileSig(id, 'print', exp, sig));
  assert.ok(!sec.checkFileSig(id, 'orig', exp, sig));
  assert.ok(!sec.checkFileSig('b'.repeat(24), 'print', exp, sig));
  assert.ok(!sec.checkFileSig(id, 'print', String(Number(exp) + 1), sig));
  assert.ok(!sec.checkFileSig(id, 'print', '1', sec.sign(`file|${id}|print|1`))); // abgelaufen
});
test('Rate-Limit', () => {
  for (let i = 0; i < 3; i++) assert.ok(sec.hit('t', 3, 60000));
  assert.ok(!sec.hit('t', 3, 60000));
});

test('Jede Antwort verbietet Suchmaschinen und Archiven das Aufnehmen und gibt keinen Referrer weiter', () => {
  const { securityHeaders } = require('../src/security');
  const headers = {};
  securityHeaders({ secure: true }, { setHeader: (k, v) => { headers[k] = v; } }, () => {});
  assert.match(headers['X-Robots-Tag'], /noindex/);
  assert.match(headers['X-Robots-Tag'], /nofollow/);
  assert.match(headers['X-Robots-Tag'], /noarchive/);
  assert.strictEqual(headers['Referrer-Policy'], 'no-referrer');
});
