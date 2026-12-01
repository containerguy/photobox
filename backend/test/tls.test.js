'use strict';
// Encrypted IPP (ipps://): switch on HTTP 426, remembered certificate, refusal of a foreign certificate.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-tls-'));
process.env.PHOTOBOX_DATA_DIR = dir;
delete process.env.PHOTOBOX_DRY_RUN;

// Self-signed certificate just for this test run, like the one a printer ships with
function selfSigned(name) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${name}`], { stdio: 'ignore' });
  } catch { return null; }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}
const certA = selfSigned('drucker-a');
const certB = selfSigned('drucker-b');
const skip = certA && certB ? false : 'openssl fehlt';

const sharp = require('sharp');
const ipp = require('../src/ipp');
const printers = require('../src/printers');
const printing = require('../src/printing');
const { createFakePrinter } = require('../src/tools/fake-printer');

const listen = (p, port = 0) => new Promise((r) => p.server.listen(port, '127.0.0.1', r));
const close = (p) => new Promise((r) => p.server.close(r));
const jpeg = () => sharp({ create: { width: 300, height: 200, channels: 3, background: '#48a' } }).jpeg().toBuffer();

test('Addresses with ipps', () => {
  assert.strictEqual(ipp.normalizeUri('ipps://192.0.2.16'), 'ipps://192.0.2.16/ipp/print');
  assert.strictEqual(ipp.normalizeUri('IPPS://192.0.2.16:631/ipp/print'), 'ipps://192.0.2.16:631/ipp/print');
  assert.strictEqual(ipp.toTls('ipp://192.0.2.16:631/ipp/print'), 'ipps://192.0.2.16:631/ipp/print');
  assert.strictEqual(ipp.normalizeUri('https://192.0.2.16'), null);
});

test('unencrypted the printer reports HTTP 426, encrypted it answers', { skip }, async () => {
  const p = createFakePrinter({ tls: certA, media: ['iso_a4_210x297mm'] });
  await listen(p);
  const port = p.server.address().port;
  try {
    await assert.rejects(ipp.getCapabilities(`ipp://127.0.0.1:${port}/ipp/print`), (e) => e.httpStatus === 426);
    const caps = await ipp.getCapabilities(`ipps://127.0.0.1:${port}/ipp/print`);
    assert.strictEqual(caps.jpeg, true);
    assert.match(caps.tlsFingerprint, /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
  } finally { await close(p); }
});

test('Adding switches to ipps on its own and remembers the certificate. A foreign certificate is refused.', { skip }, async () => {
  let p = createFakePrinter({ tls: certA, printMs: 50, media: ['iso_a4_210x297mm'] });
  await listen(p);
  const port = p.server.address().port;
  const plain = `ipp://127.0.0.1:${port}/ipp/print`;
  let printer;
  try {
    const found = await printing.checkPrinter(plain);
    assert.strictEqual(found.uri, `ipps://127.0.0.1:${port}/ipp/print`);
    printer = printers.add({ host: found.uri, name: 'Epson' });
    printer = printers.setTls(printer.id, found.uri, found.caps.tlsFingerprint);
    assert.strictEqual(printer.tlsFingerprint, found.caps.tlsFingerprint);
    // Printing over the encrypted connection
    const id = await ipp.printJob(printer.uri, await jpeg(), { media: 'iso_a4_210x297mm' });
    assert.strictEqual(p.state.received[0].media, 'iso_a4_210x297mm');
    assert.strictEqual(typeof id, 'number');
  } finally { await close(p); }

  // Same port, different certificate: someone pretends to be the printer
  p = createFakePrinter({ tls: certB, printMs: 50 });
  await listen(p, port);
  try {
    await assert.rejects(ipp.getCapabilities(printer.uri), (e) => e.code === 'TLS_PIN');
    await assert.rejects(ipp.printJob(printer.uri, await jpeg()), (e) => e.code === 'TLS_PIN' && e.retry === true);
    assert.strictEqual(p.state.received.length, 0, 'no photo may go to the wrong printer');
    // After "Accept new certificate" the next certificate is remembered
    printers.update(printer.id, { repin: true });
    assert.strictEqual(printers.get(printer.id).tlsFingerprint, '');
    const caps = await ipp.getCapabilities(printer.uri);
    assert.notStrictEqual(caps.tlsFingerprint, printer.tlsFingerprint);
  } finally { await close(p); }
});

test('the active printer is switched during setup, also when the address comes from the environment', { skip }, async () => {
  const p = createFakePrinter({ tls: certA, printMs: 50, media: ['iso_a4_210x297mm'] });
  await listen(p);
  const port = p.server.address().port;
  try {
    const env = printers.ensureFromEnv(`ipp://127.0.0.1:${port}/ipp/print`);
    printers.setActive(env.id);
    printing.invalidate();
    await printing.ensureQueue();
    const act = printers.active();
    assert.strictEqual(act.uri, `ipps://127.0.0.1:${port}/ipp/print`);
    assert.match(act.tlsFingerprint, /^[0-9A-F:]{95}$/);
    assert.strictEqual(printing.status().queue.ok, true);
    assert.strictEqual(printing.status().tls, true);
  } finally { await close(p); }
});

test('ipp and ipps with the same host and path are the same printer', () => {
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16:631/ipp/print', 'ipps://192.0.2.16/ipp/print'), true);
  assert.strictEqual(ipp.sameDevice('192.0.2.16', 'ipps://192.0.2.16:631/ipp/print'), true);
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16/ipp/print', 'ipp://192.0.2.17/ipp/print'), false);
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16:631/ipp/print', 'ipp://192.0.2.16:8631/ipp/print'), false);
});

test('after switching to ipps the address from the environment adds no second printer, an old duplicate is cleaned up', () => {
  const settings = require('../src/settings');
  settings.setInternal('printers', [
    { id: 'a1', name: 'Epson', uri: 'ipps://192.0.2.16:631/ipp/print', setCapacity: 0, cassetteCapacity: 0, setUsed: 0, cassetteUsed: 0, tlsFingerprint: Array(32).fill('AB').join(':') },
    { id: 'b2', name: 'Drucker', // automatic name of older versions
      uri: 'ipp://192.0.2.16:631/ipp/print', setCapacity: 108, cassetteCapacity: 54, setUsed: 0, cassetteUsed: 0 },
    { id: 'c3', name: 'SELPHY', uri: 'ipp://192.0.2.20/ipp/print', setCapacity: 108, cassetteCapacity: 54, setUsed: 3, cassetteUsed: 3 },
  ]);
  settings.setInternal('activePrinterId', 'a1');
  assert.strictEqual(printers.sync().id, 'a1');
  assert.deepStrictEqual(printers.list().map((p) => p.id), ['a1', 'c3']);
  assert.strictEqual(printers.ensureFromEnv('ipp://192.0.2.16:631/ipp/print').id, 'a1');
  assert.strictEqual(printers.list().length, 2);
  assert.throws(() => printers.add({ host: '192.0.2.16' }), /already exists/);
});
