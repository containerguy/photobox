'use strict';
// Several printers: add, change, activate, separate counters, takeover of the former single printer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-printers-'));
process.env.PHOTOBOX_DRY_RUN = '1';
const settings = require('../src/settings');
const printers = require('../src/printers');

test('the former single printer is taken over with its counters', () => {
  settings.update({ printerHost: '192.168.1.50', setUsed: 20, cassetteUsed: 20 });
  const l = printers.list();
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].uri, 'ipp://192.168.1.50/ipp/print');
  assert.strictEqual(printers.activeId(), l[0].id);
  const sup = printers.supplies(l[0]);
  assert.strictEqual(sup.setLeft, 88);
  assert.strictEqual(sup.cassetteLeft, 34);
});

test('second printer with its own paper size and without counters', () => {
  const p = printers.add({ host: '192.168.1.60', name: 'Epson ET-2720', media: 'iso_a4_210x297mm', scaling: 'fit' });
  assert.strictEqual(p.media, 'iso_a4_210x297mm');
  assert.strictEqual(printers.list().length, 2);
  const sup = printers.supplies(p);
  assert.strictEqual(sup.set, false);
  assert.strictEqual(sup.setWarn, false);
  assert.strictEqual(sup.cassetteWarn, false);
  assert.notStrictEqual(printers.activeId(), p.id);
});

test('duplicate address and invalid input are refused', () => {
  assert.throws(() => printers.add({ host: '192.168.1.60' }), /already exists/);
  assert.throws(() => printers.add({ host: 'no host!' }), /IP address/);
  assert.throws(() => printers.add({ host: '192.168.1.61', media: 'a4; rm -rf' }), /paper size/);
  assert.throws(() => printers.add({ host: '192.168.1.61', scaling: 'huge' }), /scaling/);
});

test('activating switches the address, counters stay separate', () => {
  const [selphy, epson] = printers.list();
  printers.setActive(epson.id);
  assert.strictEqual(settings.get('printerHost'), epson.uri);
  printers.count(epson.id, 3);                 // without capacity nothing is counted
  assert.strictEqual(printers.get(epson.id).setUsed, 0);
  printers.update(epson.id, { setCapacity: 50 });
  printers.count(epson.id, 3);
  assert.strictEqual(printers.supplies(printers.get(epson.id)).setLeft, 47);
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).setLeft, 88);
  printers.reset(selphy.id, 'kassette');
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).cassetteLeft, 54);
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).setLeft, 88);
});

test('the active printer cannot be removed, another one can', () => {
  const [selphy, epson] = printers.list();
  assert.throws(() => printers.remove(epson.id), /active printer/);
  printers.remove(selphy.id);
  assert.strictEqual(printers.list().length, 1);
});

test('the address from the environment is added but does not replace the chosen printer', () => {
  const act = printers.activeId();
  const p = printers.ensureFromEnv('ipp://192.168.1.70:631/ipp/print');
  assert.strictEqual(printers.list().length, 2);
  assert.strictEqual(printers.activeId(), act);
  assert.strictEqual(printers.ensureFromEnv('ipp://192.168.1.70:631/ipp/print').id, p.id);
});

test('printers cannot be overwritten via the general settings', () => {
  const before = printers.list().length;
  settings.update({ printers: [], activePrinterId: 'x' });
  assert.strictEqual(printers.list().length, before);
  assert.notStrictEqual(printers.activeId(), '');
});

test('without a configured printer the single counter from the settings still counts (CUPS mode)', () => {
  // own state: all printers gone, no address
  settings.setInternal('printers', []);
  settings.setInternal('activePrinterId', '');
  settings.update({ printerHost: '', setUsed: 5, cassetteUsed: 5 });
  const printing = require('../src/printing');
  assert.strictEqual(printing.supplies().setLeft, 103);
  assert.strictEqual(printing.resetSupplies('kassette').cassetteLeft, 54);
  assert.strictEqual(printing.supplies().setLeft, 103);
});

test('manual correction moves set and cassette and stays within capacity', () => {
  const p = printers.add({ host: '192.168.1.70', name: 'Korrektur' });
  printers.update(p.id, { setCapacity: 108, cassetteCapacity: 54 });
  let sup = printers.adjust(p.id, 5);
  assert.strictEqual(sup.setLeft, 103);
  assert.strictEqual(sup.cassetteLeft, 49);
  sup = printers.adjust(p.id, -2);
  assert.strictEqual(sup.setLeft, 105);
  sup = printers.adjust(p.id, -50);
  assert.strictEqual(sup.setLeft, 108);
  assert.strictEqual(sup.cassetteLeft, 54);
  sup = printers.adjust(p.id, 80);
  assert.strictEqual(sup.setLeft, 28);
  assert.strictEqual(sup.cassetteLeft, 0);
  assert.throws(() => printers.adjust('nope', 1), /not found/);
  printers.remove(p.id);
});
