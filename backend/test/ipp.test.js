'use strict';
// Test des IPP-Clients gegen einen nachgebauten Drucker: node --test
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const ipp = require('../src/ipp');

function a(tag, name, value) {
  const n = Buffer.from(name);
  const v = Buffer.isBuffer(value) ? value : Buffer.from(value);
  const b = Buffer.alloc(5 + n.length + v.length);
  b.writeUInt8(tag, 0); b.writeUInt16BE(n.length, 1); n.copy(b, 3); b.writeUInt16BE(v.length, 3 + n.length); v.copy(b, 5 + n.length);
  return b;
}
const int = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };

function fakePrinter(state, reasons, message) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      assert.strictEqual(req.headers['content-type'], 'application/ipp');
      assert.strictEqual(body.readUInt16BE(2), 0x000b); // Get-Printer-Attributes
      const parts = [Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x01]), a(0x47, 'attributes-charset', 'utf-8'), a(0x48, 'attributes-natural-language', 'en'),
        Buffer.from([0x04]), a(0x23, 'printer-state', int(state))];
      reasons.forEach((r, i) => parts.push(a(0x44, i ? '' : 'printer-state-reasons', r)));
      parts.push(a(0x41, 'printer-state-message', message), a(0x41, 'printer-make-and-model', 'Canon SELPHY CP1500'), Buffer.from([0x03]));
      res.writeHead(200, { 'Content-Type': 'application/ipp' });
      res.end(Buffer.concat(parts));
    });
  });
}

async function ask(state, reasons, message = '') {
  const srv = fakePrinter(state, reasons, message);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return ipp.interpret(await ipp.getPrinterAttributes(`127.0.0.1:${srv.address().port}`)); } finally { srv.close(); }
}

test('bereit', async () => {
  const s = await ask(3, ['none']);
  assert.strictEqual(s.state, 'idle');
  assert.deepStrictEqual(s.problems, []);
  assert.strictEqual(s.model, 'Canon SELPHY CP1500');
});
test('Papier leer', async () => assert.strictEqual((await ask(5, ['media-empty-error', 'media-needed'])).problems[0].code, 'papier'));
test('Farbband leer', async () => assert.strictEqual((await ask(5, ['marker-supply-empty-error'])).problems[0].code, 'farbband'));
test('Papierstau', async () => assert.strictEqual((await ask(5, ['media-jam-error'])).problems[0].code, 'stau'));
test('Fehler nur als Text', async () => {
  assert.strictEqual((await ask(5, ['other-error'], 'OUT OF PAPER')).problems[0].code, 'papier');
  assert.strictEqual((await ask(5, ['other-error'], 'INK USED UP')).problems[0].code, 'farbband');
  assert.strictEqual((await ask(5, ['other-error'], 'PAPER JAM')).problems[0].code, 'stau');
  assert.strictEqual((await ask(5, ['other-error'], 'WRONG INK OR PAPER')).problems[0].code, 'falsch');
});
test('unbekannter Fehler wird trotzdem gemeldet', async () => assert.strictEqual((await ask(5, ['other-error'], 'E-07')).problems[0].code, 'sonstiges'));
test('Drucker aus', async () => { await assert.rejects(ipp.getPrinterAttributes('127.0.0.1:9', 1000)); });
test('Adresse prüfen', () => {
  assert.ok(ipp.validHost('192.168.1.50'));
  assert.ok(ipp.validHost('selphy.fritz.box:631'));
  assert.ok(!ipp.validHost('192.168.1.50/ipp; rm -rf'));
  assert.ok(!ipp.validHost(''));
});
test('Papiergröße wählen', () => {
  assert.strictEqual(ipp.pickMedia(['na_index-4x6_4x6in', 'jpn_hagaki_100x148mm', 'oe_card_54x86mm'], { model: 'Canon SELPHY CP1500' }), 'jpn_hagaki_100x148mm');
  assert.strictEqual(ipp.pickMedia(['iso_a4_210x297mm']), null);
});

test('Papierwahl: SELPHY nimmt die Postkarte, Tintendrucker das Fotopapier 4 x 6 Zoll, eingelegtes Papier geht vor', () => {
  const both = ['iso_a4_210x297mm', 'jpn_hagaki_100x148mm', 'na_index-4x6_4x6in'];
  assert.strictEqual(ipp.pickMedia(both, { model: 'Canon SELPHY CP1500' }), 'jpn_hagaki_100x148mm');
  assert.strictEqual(ipp.pickMedia(both, { model: 'EPSON ET-2720 Series' }), 'na_index-4x6_4x6in');
  assert.strictEqual(ipp.pickMedia(both), 'na_index-4x6_4x6in');
  assert.strictEqual(ipp.pickMedia(both, { model: 'EPSON ET-2720 Series', ready: ['jpn_hagaki_100x148mm'] }), 'jpn_hagaki_100x148mm');
  assert.strictEqual(ipp.pickMedia(both, { model: 'EPSON ET-2720 Series', ready: ['iso_a4_210x297mm'] }), 'na_index-4x6_4x6in');
  assert.strictEqual(ipp.pickMedia(['jpn_hagaki_100x148mm'], { model: 'EPSON ET-2720 Series' }), 'jpn_hagaki_100x148mm');
  assert.strictEqual(ipp.pickMedia(['iso_a4_210x297mm']), null);
});
