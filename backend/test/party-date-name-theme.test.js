'use strict';
// Automatic party date (previous day until the day change), optional guest name, look of the UI.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-date-'));
delete process.env.PHOTOBOX_TZ;
const settings = require('../src/settings');
const partydate = require('../src/partydate');
const designs = require('../src/designs');
const { db, activeParty } = require('../src/db');
const { cleanNick, deviceLabel, createDevice } = require('../src/auth');

const at = (iso) => Date.parse(iso);

test('Party from 3 Dec 8 pm: photos at 11 pm and at 4 am carry 3 Dec', () => {
  assert.strictEqual(partydate.autoDate(at('2026-12-03T20:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-03T23:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T04:00:00+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T04:59:59+01:00')), '03.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-12-04T05:00:00+01:00')), '04.12.2026');
});

test('Day change across month and year boundaries and at the DST switch', () => {
  assert.strictEqual(partydate.autoDate(at('2027-01-01T02:00:00+01:00')), '31.12.2026');
  assert.strictEqual(partydate.autoDate(at('2026-03-01T03:00:00+01:00')), '28.02.2026');
  // Summer time starts on 29 Mar 2026: 04:59 summer time still counts as the previous day, 05:00 no longer
  assert.strictEqual(partydate.autoDate(at('2026-03-29T04:59:00+02:00')), '28.03.2026');
  assert.strictEqual(partydate.autoDate(at('2026-03-29T05:00:00+02:00')), '29.03.2026');
  // Winter time starts on 25 Oct 2026: the doubled hour from 2 to 3 am belongs to the previous day
  assert.strictEqual(partydate.autoDate(at('2026-10-25T02:30:00+02:00')), '24.10.2026');
  assert.strictEqual(partydate.autoDate(at('2026-10-25T02:30:00+01:00')), '24.10.2026');
  assert.strictEqual(partydate.autoDate(at('2026-10-25T05:00:00+01:00')), '25.10.2026');
  // The server may run in UTC: the computation uses the party time zone (default Europe/Berlin)
  assert.strictEqual(partydate.autoDate(at('2026-07-04T02:30:00Z')), '03.07.2026');
  assert.strictEqual(partydate.autoDate(at('2026-07-04T03:00:00Z')), '04.07.2026');
});

test('The hour of the day change is configurable, invalid values are discarded', () => {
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

test('New install: party without a fixed date, a fixed date wins', () => {
  const p = activeParty();
  assert.strictEqual(p.date_label, '');
  assert.ok(partydate.isAuto(p));
  assert.match(partydate.dateLabel(p), /^\d\d\.\d\d\.\d{4}$/);
  const fixed = { name: 'New Year', date_label: ' New Year 2026 ' };
  assert.ok(!partydate.isAuto(fixed));
  assert.strictEqual(partydate.dateLabel(fixed, at('2027-01-01T03:00:00+01:00')), 'New Year 2026');
  // Banner: date of the moment the photo was taken
  const auto = partydate.withDate({ name: 'Basement', date_label: '' }, at('2026-12-04T04:00:00+01:00'));
  assert.strictEqual(designs.bannerText('{party} · {date}', auto, 'party'), 'Basement · 03.12.2026');
  assert.strictEqual(designs.bannerText('{party} · {datum}', auto, 'party'), 'Basement · 03.12.2026', 'the old placeholder still works');
  assert.strictEqual(designs.bannerText('', auto, 'datum'), '03.12.2026');
  assert.strictEqual(partydate.withDate(null), null);
});

test('Guest name: shortened, without control characters and angle brackets, never required', () => {
  assert.strictEqual(cleanNick('  Anna   Müller '), 'Anna Müller');
  assert.strictEqual(cleanNick('<script>alert(1)</script>'), 'script alert(1) /script');
  assert.strictEqual(cleanNick('A\u0000B‮C\nD'), 'A B C D');
  assert.strictEqual(cleanNick(''), '');
  assert.strictEqual(cleanNick(undefined), '');
  assert.strictEqual(cleanNick({ toString: () => 'x' }), '');
  assert.strictEqual(Array.from(cleanNick('ä'.repeat(80))).length, 30);
  assert.strictEqual(deviceLabel({ name: 'iPhone of guest 3', nick: 'Anna' }), 'Anna (iPhone of guest 3)');
  assert.strictEqual(deviceLabel({ name: 'iPhone of guest 3', nick: null }), 'iPhone of guest 3');
});

test('Creating a device: name only for guests, a box gets none', () => {
  const req = { get: () => 'Mozilla/5.0 (iPhone)', ip: '127.0.0.1' };
  const g = createDevice('gast', req, activeParty().id, ' Ben ');
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(g.id).nick, 'Ben');
  const without = createDevice('gast', req, activeParty().id);
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(without.id).nick, null);
  const b = createDevice('box', req, null, 'Evil');
  assert.strictEqual(db.prepare('SELECT nick FROM devices WHERE id = ?').get(b.id).nick, null);
});

test('Look: only known themes and real color values are saved', () => {
  assert.deepStrictEqual(settings.uiView(), { theme: 'standard', accent: '' });
  settings.update({ uiTheme: 'terminal', uiAccent: '#2EE6A6' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '#2ee6a6' });
  settings.update({ uiTheme: 'x"><script>', uiAccent: 'red;background:url(//evil)' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '#2ee6a6' });
  settings.update({ uiAccent: '' });
  assert.deepStrictEqual(settings.uiView(), { theme: 'terminal', accent: '' });
  assert.deepStrictEqual(settings.uiView({ uiTheme: 'broken', uiAccent: 7 }), { theme: 'standard', accent: '' });
});

test('Frontend: dark or light per page, accent color stays readable', async () => {
  const t = await import(pathToFileURL(path.join(__dirname, '../../frontend/js/theme.js')).href);
  assert.strictEqual(t.modeFor('/admin/fotos', 'standard'), 'light');
  assert.strictEqual(t.modeFor('/gast', 'standard'), 'dark');
  assert.strictEqual(t.modeFor('/admin', 'terminal'), 'dark');
  assert.strictEqual(t.modeFor('/', 'nacht'), 'dark');
  assert.strictEqual(t.modeFor('/gast', 'hell'), 'light');
  assert.strictEqual(t.modeFor('/box', 'hell'), 'dark');
  assert.deepStrictEqual(t.cleanUi({ theme: 'nothing', accent: 'javascript:1', logo: '")url(//evil' }), { theme: 'standard', accent: '', logo: '' });
  assert.deepStrictEqual(t.cleanUi({ theme: 'fankurve', logo: '0123456789ab' }), { theme: 'fankurve', accent: '', logo: '0123456789ab' });
  assert.strictEqual(t.modeFor('/admin', 'fankurve'), 'dark');
  assert.strictEqual(t.modeFor('/gast', 'fankurve'), 'dark');
  assert.deepStrictEqual(t.THEMES.map((x) => x.id), settings.UI_THEMES);
  for (const accent of ['#ffffff', '#000000', '#ffee00', '#2ee6a6', '#1d4ed8', '#e0457b']) {
    for (const mode of ['dark', 'light']) {
      const v = t.accentVars(accent, mode);
      assert.ok(t.contrast(v['--accent'], v['--accent-text']) >= 4.5, `text on ${accent}`);
      assert.ok(t.contrast(v['--accent-dark'], mode === 'dark' ? '#1b2230' : '#ffffff') >= 4.5, `${accent} as text (${mode})`);
    }
  }
});
