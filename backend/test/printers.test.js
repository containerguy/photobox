'use strict';
// Mehrere Drucker: anlegen, ändern, aktivieren, eigene Zähler, Übernahme des bisherigen einzelnen Druckers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-printers-'));
process.env.FOTOBOX_DRY_RUN = '1';
const settings = require('../src/settings');
const printers = require('../src/printers');

test('bisheriger einzelner Drucker wird samt Zähler übernommen', () => {
  settings.update({ printerHost: '192.168.1.50', setUsed: 20, cassetteUsed: 20 });
  const l = printers.list();
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].uri, 'ipp://192.168.1.50/ipp/print');
  assert.strictEqual(printers.activeId(), l[0].id);
  const sup = printers.supplies(l[0]);
  assert.strictEqual(sup.setLeft, 88);
  assert.strictEqual(sup.cassetteLeft, 34);
});

test('zweiter Drucker mit eigenem Format und ohne Zähler', () => {
  const p = printers.add({ host: '192.168.1.60', name: 'Epson ET-2720', media: 'iso_a4_210x297mm', scaling: 'fit' });
  assert.strictEqual(p.media, 'iso_a4_210x297mm');
  assert.strictEqual(printers.list().length, 2);
  const sup = printers.supplies(p);
  assert.strictEqual(sup.set, false);
  assert.strictEqual(sup.setWarn, false);
  assert.strictEqual(sup.cassetteWarn, false);
  assert.notStrictEqual(printers.activeId(), p.id);
});

test('doppelte Adresse und ungültige Eingaben werden abgelehnt', () => {
  assert.throws(() => printers.add({ host: '192.168.1.60' }), /schon angelegt/);
  assert.throws(() => printers.add({ host: 'kein host!' }), /IP-Adresse/);
  assert.throws(() => printers.add({ host: '192.168.1.61', media: 'a4; rm -rf' }), /Papierformat/);
  assert.throws(() => printers.add({ host: '192.168.1.61', scaling: 'riesig' }), /Skalierung/);
});

test('aktivieren stellt die Adresse um, Zähler bleiben getrennt', () => {
  const [selphy, epson] = printers.list();
  printers.setActive(epson.id);
  assert.strictEqual(settings.get('printerHost'), epson.uri);
  printers.count(epson.id, 3);                 // ohne Kapazität wird nicht gezählt
  assert.strictEqual(printers.get(epson.id).setUsed, 0);
  printers.update(epson.id, { setCapacity: 50 });
  printers.count(epson.id, 3);
  assert.strictEqual(printers.supplies(printers.get(epson.id)).setLeft, 47);
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).setLeft, 88);
  printers.reset(selphy.id, 'kassette');
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).cassetteLeft, 54);
  assert.strictEqual(printers.supplies(printers.get(selphy.id)).setLeft, 88);
});

test('der aktive Drucker lässt sich nicht entfernen, ein anderer schon', () => {
  const [selphy, epson] = printers.list();
  assert.throws(() => printers.remove(epson.id), /aktive/);
  printers.remove(selphy.id);
  assert.strictEqual(printers.list().length, 1);
});

test('Adresse aus der Umgebung wird angelegt, verdrängt aber den gewählten Drucker nicht', () => {
  const act = printers.activeId();
  const p = printers.ensureFromEnv('ipp://192.168.1.70:631/ipp/print');
  assert.strictEqual(printers.list().length, 2);
  assert.strictEqual(printers.activeId(), act);
  assert.strictEqual(printers.ensureFromEnv('ipp://192.168.1.70:631/ipp/print').id, p.id);
});

test('Drucker lassen sich nicht über die allgemeinen Einstellungen überschreiben', () => {
  const before = printers.list().length;
  settings.update({ printers: [], activePrinterId: 'x' });
  assert.strictEqual(printers.list().length, before);
  assert.notStrictEqual(printers.activeId(), '');
});

test('ohne angelegten Drucker zählt weiter der eine Zähler aus den Einstellungen (Betrieb über CUPS)', () => {
  // eigener Zustand: alle Drucker weg, keine Adresse
  settings.setInternal('printers', []);
  settings.setInternal('activePrinterId', '');
  settings.update({ printerHost: '', setUsed: 5, cassetteUsed: 5 });
  const printing = require('../src/printing');
  assert.strictEqual(printing.supplies().setLeft, 103);
  assert.strictEqual(printing.resetSupplies('kassette').cassetteLeft, 54);
  assert.strictEqual(printing.supplies().setLeft, 103);
});
