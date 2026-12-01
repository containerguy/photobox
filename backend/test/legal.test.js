'use strict';
// Legal notice and privacy policy: templates, saved texts and length limit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-legal-'));
const settings = require('../src/settings');
const legal = require('../src/legal');

test('Without own texts: legal notice empty, privacy policy shows the template with the current periods', () => {
  const v = legal.view();
  assert.strictEqual(v.impressum, '');
  assert.strictEqual(v.datenschutzIsTemplate, true);
  assert.match(v.datenschutz, /^# Privacy policy/, 'server language defaults to English');
  assert.match(v.datenschutz, /deleted automatically after 30 days/);
  const de = legal.view(settings.getAll(), 'de-DE');
  assert.match(de.datenschutz, /^# Datenschutzerklärung/);
  assert.match(de.datenschutz, /nach 30 Tagen automatisch gelöscht/);
  assert.match(de.datenschutz, /Nach 7 Tagen wird die IP-Adresse im Protokoll gekürzt/);
  assert.doesNotMatch(de.datenschutz, /Nextcloud/, 'Nextcloud only when the backup is switched on');
  settings.update({ retentionDays: 0, ipRetentionDays: 14 });
  const t = legal.templates(settings.getAll(), 'de');
  assert.match(t.datenschutz, /bis der Gastgeber sie löscht/);
  assert.match(t.datenschutz, /Nach 14 Tagen/);
  assert.match(legal.templates(settings.getAll(), 'en').datenschutz, /After 14 days/);
  assert.match(legal.datenschutzTemplate({ ...settings.getAll(), nextcloud: { enabled: true } }, 'de'), /Nextcloud des Gastgebers/);
  assert.match(legal.datenschutzTemplate({ ...settings.getAll(), nextcloud: { enabled: true } }, 'en'), /Nextcloud of the host/);
});

test('The templates contain only placeholders, no real data', () => {
  assert.match(legal.IMPRESSUM_TEMPLATE, /\[Vorname Nachname\]/);
  assert.match(legal.IMPRESSUM_EN, /\[First name Last name\]/);
  for (const lang of ['de', 'en']) assert.doesNotMatch(legal.IMPRESSUM_TEMPLATE + legal.IMPRESSUM_EN + legal.datenschutzTemplate(undefined, lang), /@|https?:/);
});

test('Saved texts are shown and limited to 12000 characters', () => {
  settings.update({ legal: { impressum: '# Imprint\n\nJane Doe', datenschutz: '  Own text  ' } });
  let v = legal.view();
  assert.strictEqual(v.impressum, '# Imprint\n\nJane Doe');
  assert.strictEqual(v.datenschutz, 'Own text');
  assert.strictEqual(v.datenschutzIsTemplate, false);
  settings.update({ legal: { impressum: 'x'.repeat(20000) } });
  v = legal.view();
  assert.strictEqual(v.impressum.length, 12000);
  assert.strictEqual(v.datenschutz, 'Own text', 'the other text stays untouched');
  settings.update({ legal: { datenschutz: '' } });
  assert.strictEqual(legal.view().datenschutzIsTemplate, true);
  settings.update({ legal: 'broken' });
  assert.strictEqual(legal.view().impressum.length, 12000, 'a wrong type is discarded');
});

test('The language set in the admin area applies to texts without a requested language', () => {
  const i18n = require('../src/i18n');
  settings.update({ language: 'de' });
  assert.strictEqual(i18n.serverLanguage(), 'de');
  assert.match(legal.view().datenschutz, /^# Datenschutzerklärung/);
  settings.update({ language: 'fr' });
  assert.strictEqual(settings.get('language'), 'de', 'unknown languages are not saved');
  assert.match(legal.view(settings.getAll(), 'en').datenschutz, /^# Privacy policy/, 'a requested language still wins');
  settings.update({ language: 'en' });
  assert.strictEqual(i18n.serverLanguage(), 'en');
});
