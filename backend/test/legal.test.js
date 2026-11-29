'use strict';
// Impressum und Datenschutzerklärung: Vorlagen, gespeicherte Texte und Längenbegrenzung.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-legal-'));
const settings = require('../src/settings');
const legal = require('../src/legal');

test('Ohne eigene Texte: Impressum leer, Datenschutz zeigt die Vorlage mit den aktuellen Fristen', () => {
  const v = legal.view();
  assert.strictEqual(v.impressum, '');
  assert.strictEqual(v.datenschutzIsTemplate, true);
  assert.match(v.datenschutz, /^# Datenschutzerklärung/);
  assert.match(v.datenschutz, /nach 30 Tagen automatisch gelöscht/);
  assert.match(v.datenschutz, /Nach 7 Tagen wird die IP-Adresse im Protokoll gekürzt/);
  assert.doesNotMatch(v.datenschutz, /Nextcloud/, 'Nextcloud nur, wenn die Sicherung eingeschaltet ist');
  settings.update({ retentionDays: 0, ipRetentionDays: 14 });
  const t = legal.templates();
  assert.match(t.datenschutz, /bis der Gastgeber sie löscht/);
  assert.match(t.datenschutz, /Nach 14 Tagen/);
  assert.match(legal.datenschutzTemplate({ ...settings.getAll(), nextcloud: { enabled: true } }), /Nextcloud des Gastgebers/);
});

test('Die Vorlagen enthalten nur Platzhalter, keine echten Angaben', () => {
  assert.match(legal.IMPRESSUM_TEMPLATE, /\[Vorname Nachname\]/);
  assert.doesNotMatch(legal.IMPRESSUM_TEMPLATE + legal.datenschutzTemplate(), /@|https?:/);
});

test('Gespeicherte Texte werden angezeigt und auf 12000 Zeichen begrenzt', () => {
  settings.update({ legal: { impressum: '# Impressum\n\nMax Mustermann', datenschutz: '  Eigener Text  ' } });
  let v = legal.view();
  assert.strictEqual(v.impressum, '# Impressum\n\nMax Mustermann');
  assert.strictEqual(v.datenschutz, 'Eigener Text');
  assert.strictEqual(v.datenschutzIsTemplate, false);
  settings.update({ legal: { impressum: 'x'.repeat(20000) } });
  v = legal.view();
  assert.strictEqual(v.impressum.length, 12000);
  assert.strictEqual(v.datenschutz, 'Eigener Text', 'der andere Text bleibt unberührt');
  settings.update({ legal: { datenschutz: '' } });
  assert.strictEqual(legal.view().datenschutzIsTemplate, true);
  settings.update({ legal: 'kaputt' });
  assert.strictEqual(legal.view().impressum.length, 12000, 'falscher Typ wird verworfen');
});
