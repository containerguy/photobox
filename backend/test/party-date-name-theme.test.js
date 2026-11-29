'use strict';
// Automatisches Party-Datum (Vortag bis zum Tageswechsel), freiwilliger Gast-Name, Aussehen der Oberfläche.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-datum-'));
delete process.env.FOTOBOX_TZ;
const settings = require('../src/settings');
const partydate = require('../src/partydate');
const designs = require('../src/designs');
const { db, activeParty } = require('../src/db');
const { cleanNick, deviceLabel, createDevice } = require('../src/auth');

const at = (iso) => Date.parse(iso);

test('Party ab 03.12. 20 Uhr: Fotos um 23 Uhr und um 4 Uhr nachts tragen den 03.12.', () => {
  assert.strictEqual(partydate.autoDate(at('2026-12-03T20:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-03T23:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T04:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T04:59:59+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T05:00:00+01:00')), '04.12.2026');
});

test('Tageswechsel über Monats- und Jahresgrenze und bei der Zeitumstellung', () => {
  assert.strictEqual(partydate.autoDate(at('2027-01-01T02:00:00+01:00')), '31.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-03-01T03:00:00+01:00')), '28.02.2026');
  // Sommerzeit beginnt am 29.03.2026: 04:59 Sommerzeit zählt noch zum Vortag, 05:00 nicht mehr
  assert.strictEqual(partydate.autoDate(at('2026-03-29T04:59:00+02:00')), '28.03.2026');
  assert.strictEqual(partydate.autoDate(at('2026-03-29T05:00:00+02:00')), '29.03.2026');
  // Winterzeit beginnt am 25.10.2026: die doppelte Stunde 2 bis 3 Uhr gehört zum Vortag
  assert.strictEqual(partydate.autoDate(at('2026-10-25T02:30:00+02:00')), '24.10.2026');
  assert.strictEqual(partydate.autoDate(at('2026-10-25T02:30:00+01:00')), '24.10.2026');
  assert.strictEqual(partydate.autoDate(at('2026-10-25T05:00:00+01:00')), '25.10.2026');
  // Der Server darf in UTC laufen: gerechnet wird in deutscher Zeit
  assert.strictEqual(partydate.autoDate(at('2026-07-04T02:30:00Z')), '03.07.2026');
  assert.strictEqual(partydate.autoDate(at('2026-07-04T03:00:00Z')), '04.07.2026');
});

test('Uhrzeit des Tageswechsels ist einstellbar, ungültige Werte werden verworfen', () => {
  assert.strictEqual(settings.get('dateRollHour'), 5);
  assert.strictEqual(partydate.autoDate(at('2026-12-04T01:00:00+01:00'), 0), '04.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T06:30:00+01:00'), 7), '03.12.2026');
  settings.update({ dateRollHour: 24 });
  assert.strictEqual(settings.get('dateRollHour'), 5);
  settings.update({ dateRollHour: '3' });
  assert.strictEqual(settings.get('dateRollHour'), 3);
  const p = { name: 'Test', date_label: '' };
  assert.strictEqual(partydate.dateLabel(p, at('2026-12-04T04:00:00+01:00')), '04.12.2026');
  settings.update({ dateRollHour: 5 });
  assert.strictEqual(partydate.dateLabel(p, at('2026-12-04T04:00:00+01:00')), '03.12.2026');
});

test('Neue Installation: Party ohne festes Datum, festes Datum hat Vorrang', () => {
  const p = activeParty();
  assert.strictEqual(p.date_label, '');
  assert.ok(partydate.isAuto(p));
  assert.match(partydate.dateLabel(p), /^\d\d\.\d\d\.\d{4}$/);
  const fest = { name: 'Silvester', date_label: ' Silvester 2026 ' };
  assert.ok(!partydate.isAuto(fest));
  assert.strictEqual(partydate.dateLabel(fest, at('2027-01-01T03:00:00+01:00')), 'Silvester 2026');
  // Banner: Datum vom Zeitpunkt der Aufnahme
  const auto = partydate.withDate({ name: 'Doe', date_label: '' }, at('2026-12-04T04:00:00+01:00'));
  assert.strictEqual(designs.bannerText('{party} · {datum}', auto, 'party'), 'Doe · 03.12.2026');
  assert.strictEqual(designs.bannerText('', auto, 'datum'), '03.12.2026');
  assert.strictEqual(partydate.withDate(null), null);
});

test('Gast-Name: gekürzt, ohne Steuerzeichen und spitze Klammern, nie Pflicht', () => {
  assert.strictEqual(cleanNick('  Anna   Müller '), 'Anna Müller');
  assert.strictEqual(cleanNick('<script>alert(1)</script>'), 'script alert(1) /script');
  assert.strictEqual(cleanNick('A\u0000B‮C\nD'), 'A B C D');
  assert.strictEqual(cleanNick(''), '');
  assert.strictEqual(cleanNick(undefined), '');
  assert.strictEqual(cleanNick({ toString: () => 'x' }), '');
  assert.strictEqual(Array.from(cleanNick('ä'.repeat(80))).length, 30);
  assert.strictEqual(deviceLabel({ name: 'iPhone von Gast 3', nick: 'Anna' }), 'Anna (iPhone von Gast 3)');
  assert.strictEqual(deviceLabel({ name: 'iPhone von Gast 3', nick: null }), 'iPhone von Gast 3');
});

test('Gerät anlegen: Name nur für Gäste, Box bekommt keinen', () => {
  const req = { get: () => 'Mozilla/5.0 (iPhone)', ip: '127.0.0.1' };
  const g = createDevice('gast', req, activeParty().id, ' Ben ');
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(g.id).nick, 'Ben');
  const ohne = createDevice('gast', req, activeParty().id);
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(ohne.id).nick, null);
  const b = createDevice('box', req, null, 'Böse');
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(b.id).nick, null);
});

test('Aussehen: nur bekannte Vorlagen und echte Farbwerte werden gespeichert', () => {
  assert.deepStrictEqual(settings.uiView(), { theme: 'standard', accent: '' });
  settings.update({ uiTheme: 'terminal', uiAccent: '#2EE6A6' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '#2ee6a6' });
  settings.update({ uiTheme: 'x"><script>', uiAccent: 'red;background:url(//boese)' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '#2ee6a6' });
  settings.update({ uiAccent: '' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '' });
  assert.deepStrictEqual(settings.uiView({ uiTheme: 'kaputt', uiAccent: 7 }), { theme: 'standard', accent: '' });
});

test('Frontend: dunkel oder hell je Seite, Akzentfarbe bleibt lesbar', async () => {
  const t = await import(pathToFileURL(path.join(__dirname, '../../frontend/js/theme.js')).href);
  assert.strictEqual(t.modeFor('/admin/fotos', 'standard'), 'light');
  assert.strictEqual(t.modeFor('/gast', 'standard'), 'dark');
  assert.strictEqual(t.modeFor('/admin', 'terminal'), 'dark');
  assert.strictEqual(t.modeFor('/', 'nacht'), 'dark');
  assert.strictEqual(t.modeFor('/gast', 'hell'), 'light');
  assert.strictEqual(t.modeFor('/box', 'hell'), 'dark');
  assert.deepStrictEqual(t.cleanUi({ theme: 'nix', accent: 'javascript:1' }), { theme: 'standard', accent: '' });
  assert.deepStrictEqual(t.THEMES.map((x) => x.id), settings.UI_THEMES);
  for (const accent of ['#ffffff', '#000000', '#ffee00', '#2ee6a6', '#1d4ed8', '#e0457b']) {
    for (const mode of ['dark', 'light']) {
      const v = t.accentVars(accent, mode);
      assert.ok(t.contrast(v['--accent'], v['--accent-text']) >= 4.5, `Schrift auf ${accent}`);
      assert.ok(t.contrast(v['--accent-dark'], mode === 'dark' ? '#1b2230' : '#ffffff') >= 4.5, `${accent} als Schrift (${mode})`);
    }
  }
});
