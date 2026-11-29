'use strict';
// Verschlüsseltes IPP (ipps://): Wechsel bei HTTP 426, gemerktes Zertifikat, Ablehnung bei fremdem Zertifikat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-tls-'));
process.env.FOTOBOX_DATA_DIR = dir;
delete process.env.FOTOBOX_DRY_RUN;

// Selbst ausgestelltes Zertifikat nur für diesen Testlauf, wie es ein Drucker mitbringt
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

test('Adressen mit ipps', () => {
  assert.strictEqual(ipp.normalizeUri('ipps://192.0.2.16'), 'ipps://192.0.2.16/ipp/print');
  assert.strictEqual(ipp.normalizeUri('IPPS://192.0.2.16:631/ipp/print'), 'ipps://192.0.2.16:631/ipp/print');
  assert.strictEqual(ipp.toTls('ipp://192.0.2.16:631/ipp/print'), 'ipps://192.0.2.16:631/ipp/print');
  assert.strictEqual(ipp.normalizeUri('https://192.0.2.16'), null);
});

test('unverschlüsselt meldet der Drucker HTTP 426, verschlüsselt antwortet er', { skip }, async () => {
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

test('Anlegen wechselt von selbst auf ipps und merkt sich das Zertifikat. Ein fremdes Zertifikat wird abgelehnt.', { skip }, async () => {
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
    // Drucken über die verschlüsselte Verbindung
    const id = await ipp.printJob(printer.uri, await jpeg(), { media: 'iso_a4_210x297mm' });
    assert.strictEqual(p.state.received[0].media, 'iso_a4_210x297mm');
    assert.strictEqual(typeof id, 'number');
  } finally { await close(p); }

  // Derselbe Port, anderes Zertifikat: jemand gibt sich als Drucker aus
  p = createFakePrinter({ tls: certB, printMs: 50 });
  await listen(p, port);
  try {
    await assert.rejects(ipp.getCapabilities(printer.uri), (e) => e.code === 'TLS_PIN');
    await assert.rejects(ipp.printJob(printer.uri, await jpeg()), (e) => e.code === 'TLS_PIN' && e.retry === true);
    assert.strictEqual(p.state.received.length, 0, 'an den falschen Drucker darf kein Foto gehen');
    // Nach "Neues Zertifikat übernehmen" wird das nächste Zertifikat gemerkt
    printers.update(printer.id, { repin: true });
    assert.strictEqual(printers.get(printer.id).tlsFingerprint, '');
    const caps = await ipp.getCapabilities(printer.uri);
    assert.notStrictEqual(caps.tlsFingerprint, printer.tlsFingerprint);
  } finally { await close(p); }
});

test('der aktive Drucker wird beim Einrichten umgestellt, auch wenn die Adresse aus der Umgebung kommt', { skip }, async () => {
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

test('ipp und ipps mit gleichem Host und Pfad sind derselbe Drucker', () => {
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16:631/ipp/print', 'ipps://192.0.2.16/ipp/print'), true);
  assert.strictEqual(ipp.sameDevice('192.0.2.16', 'ipps://192.0.2.16:631/ipp/print'), true);
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16/ipp/print', 'ipp://192.0.2.17/ipp/print'), false);
  assert.strictEqual(ipp.sameDevice('ipp://192.0.2.16:631/ipp/print', 'ipp://192.0.2.16:8631/ipp/print'), false);
});

test('nach dem Wechsel auf ipps legt die Adresse aus der Umgebung keinen zweiten Drucker an, ein alter Doppelter wird aufgeräumt', () => {
  const settings = require('../src/settings');
  settings.setInternal('printers', [
    { id: 'a1', name: 'Epson', uri: 'ipps://192.0.2.16:631/ipp/print', setCapacity: 0, cassetteCapacity: 0, setUsed: 0, cassetteUsed: 0, tlsFingerprint: Array(32).fill('AB').join(':') },
    { id: 'b2', name: 'Drucker', uri: 'ipp://192.0.2.16:631/ipp/print', setCapacity: 108, cassetteCapacity: 54, setUsed: 0, cassetteUsed: 0 },
    { id: 'c3', name: 'SELPHY', uri: 'ipp://192.0.2.20/ipp/print', setCapacity: 108, cassetteCapacity: 54, setUsed: 3, cassetteUsed: 3 },
  ]);
  settings.setInternal('activePrinterId', 'a1');
  assert.strictEqual(printers.sync().id, 'a1');
  assert.deepStrictEqual(printers.list().map((p) => p.id), ['a1', 'c3']);
  assert.strictEqual(printers.ensureFromEnv('ipp://192.0.2.16:631/ipp/print').id, 'a1');
  assert.strictEqual(printers.list().length, 2);
  assert.throws(() => printers.add({ host: '192.0.2.16' }), /schon angelegt/);
});
