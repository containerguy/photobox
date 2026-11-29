'use strict';
// Druck direkt per IPP gegen den nachgebauten Drucker
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const ipp = require('../src/ipp');
const { createFakePrinter } = require('../src/tools/fake-printer');

async function withPrinter(opts, fn) {
  const p = createFakePrinter({ printMs: 150, ...opts });
  await new Promise((r) => p.server.listen(0, '127.0.0.1', r));
  try { return await fn(`ipp://127.0.0.1:${p.server.address().port}/ipp/print`, p.state); } finally { p.server.close(); }
}
const jpeg = () => sharp({ create: { width: 1872, height: 1248, channels: 3, background: '#48a' } }).jpeg().toBuffer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('Fähigkeiten des Druckers lesen', () => withPrinter({}, async (uri) => {
  const c = await ipp.getCapabilities(uri);
  assert.strictEqual(c.jpeg, true);
  assert.strictEqual(c.media, 'jpn_hagaki_100x148mm');
  assert.strictEqual(c.maxCopies, 99);
}));

test('JPEG drucken und auf Fertigmeldung warten', () => withPrinter({}, async (uri, state) => {
  const img = await jpeg();
  const id = await ipp.printJob(uri, img, { copies: 2, media: 'jpn_hagaki_100x148mm' });
  assert.deepStrictEqual(state.received[0], { id, copies: 2, bytes: img.length, media: 'jpn_hagaki_100x148mm' });
  assert.strictEqual(await ipp.jobState(uri, id), 'aktiv');
  await sleep(400);
  assert.strictEqual(await ipp.jobState(uri, id), 'fertig');
  assert.strictEqual(await ipp.jobState(uri, 999), 'unbekannt');
}));

test('Abbrechen', () => withPrinter({ printMs: 5000 }, async (uri) => {
  const id = await ipp.printJob(uri, await jpeg());
  await ipp.cancelJob(uri, id);
  assert.strictEqual(await ipp.jobState(uri, id), 'abgebrochen');
}));

test('kein JPEG wird abgelehnt', () => withPrinter({}, async (uri) => {
  await assert.rejects(ipp.printJob(uri, Buffer.from('kein Bild')), /Bildformat/);
}));

test('Adressen', () => {
  assert.strictEqual(ipp.normalizeUri('192.168.1.50'), 'ipp://192.168.1.50/ipp/print');
  assert.strictEqual(ipp.normalizeUri('ipp://192.168.1.50:631/ipp/print'), 'ipp://192.168.1.50:631/ipp/print');
  assert.strictEqual(ipp.normalizeUri('http://boese.example/'), null);
  assert.strictEqual(ipp.normalizeUri('192.168.1.50/../x y'), null);
});

test('Netzfehler beim Drucken gilt als vorübergehend', async () => {
  await assert.rejects(ipp.printJob('127.0.0.1:9', Buffer.from([0xff, 0xd8])), (e) => e.retry === true);
});
test('Ablehnung durch den Drucker ist endgültig', () => withPrinter({}, async (uri) => {
  await assert.rejects(ipp.printJob(uri, Buffer.from('kein Bild')), (e) => e.retry === false);
}));

test('Tintendrucker ohne Postkarte: Format bleibt dem Drucker überlassen, Liste und Skalierung werden gelesen', () =>
  withPrinter({ media: ['iso_a4_210x297mm', 'iso_a5_148x210mm'], scaling: ['auto', 'fit', 'fill'], model: 'EPSON ET-2720 Series' }, async (uri, state) => {
    const c = await ipp.getCapabilities(uri);
    assert.strictEqual(c.media, null);
    assert.deepStrictEqual(c.mediaList, ['iso_a4_210x297mm', 'iso_a5_148x210mm']);
    assert.deepStrictEqual(c.scaling, ['auto', 'fit', 'fill']);
    assert.strictEqual(c.model, 'EPSON ET-2720 Series');
    await ipp.printJob(uri, await jpeg(), { media: 'iso_a4_210x297mm', scaling: 'fit' });
    assert.strictEqual(state.received[0].media, 'iso_a4_210x297mm');
    assert.strictEqual(state.received[0].scaling, 'fit');
  }));
