'use strict';
// Presets per look: own default design and own logo; switching the look switches both. Old single logo is migrated.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { startServer } = require('./helpers/server');

const solid = (w, h, background) => sharp({ create: { width: w, height: h, channels: 4, background } }).png().toBuffer();

test('designs.resolve: the design of the active look wins, if it is allowed', () => {
  const designs = require('../src/designs');
  const base = { designs: [], defaultDesign: 'dunkel', uiTheme: 'standard', themePresets: { fankurve: { design: 'fanschal' } } };
  assert.strictEqual(designs.resolve(base).defaultDesign, 'dunkel');
  assert.strictEqual(designs.resolve({ ...base, uiTheme: 'fankurve' }).defaultDesign, 'fanschal');
  // Not allowed or unknown: the general default applies
  assert.strictEqual(designs.resolve({ ...base, uiTheme: 'fankurve', designs: ['dunkel', 'klassisch'] }).defaultDesign, 'dunkel');
  assert.strictEqual(designs.resolve({ ...base, uiTheme: 'fankurve', themePresets: { fankurve: { design: 'gibtsnicht' } } }).defaultDesign, 'dunkel');
  assert.strictEqual(designs.resolve({ ...base, uiTheme: 'fankurve', themePresets: { fankurve: { design: '' } } }).defaultDesign, 'dunkel');
});

test('API: presets are saved per look and switch with the look, logos too', async () => {
  // An installation from before 2.2 with the fan look and one logo for everything (migrated on first use)
  const srv = await startServer({}, { prefix: 'photobox-presets-' });
  const dir = srv.dir;
  srv.db.prepare(`INSERT INTO settings (key,value) VALUES ('uiTheme', '"fankurve"') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  fs.writeFileSync(path.join(dir, 'logo.png'), await solid(200, 100, '#00c800'));
  try {
    const admin = srv.login('admin');
    // The old logo now belongs to the fan look, the fan look brings the scarf design
    let info = (await srv.call('GET', '/api/v1/info')).body;
    assert.match(info.ui.logo, /^[0-9a-f]{12}$/);
    assert.strictEqual(info.layout.defaultDesign, 'fanschal');
    assert.ok(!fs.existsSync(path.join(dir, 'logo.png')));
    assert.ok(fs.existsSync(path.join(dir, 'logos', 'fankurve.png')));
    let s = (await srv.call('GET', '/api/v1/admin/settings', { cookie: admin })).body;
    assert.strictEqual(s.logos.fankurve, info.ui.logo);
    assert.strictEqual(s.logos.standard, '');
    assert.deepStrictEqual(s.themePresets.fankurve, { design: 'fanschal' });

    // Logo for another look: the active logo stays
    const up = await srv.call('PUT', '/api/v1/admin/logo?theme=nacht', { cookie: admin, raw: await solid(100, 100, '#0000ff'), type: 'image/png' });
    assert.strictEqual(up.status, 200);
    assert.strictEqual(up.body.theme, 'nacht');
    assert.strictEqual(up.body.active, info.ui.logo);
    assert.notStrictEqual(up.body.logo, info.ui.logo);
    assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.ui.logo, info.ui.logo);
    // Logo of a look that is not active: only for admins, everyone else gets the active one
    const nightAdmin = await srv.call('GET', `/api/v1/logo.png?theme=nacht&v=${up.body.logo}`, { cookie: admin });
    const nightGuest = await srv.call('GET', `/api/v1/logo.png?theme=nacht&v=${up.body.logo}`);
    const activeGuest = await srv.call('GET', '/api/v1/logo.png');
    assert.strictEqual(nightAdmin.status, 200);
    assert.notStrictEqual(nightAdmin.text, nightGuest.text);
    assert.strictEqual(nightGuest.text, activeGuest.text);
    // Unknown look: the active one
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/logo?theme=../../x', { cookie: admin, raw: await solid(50, 50, '#ff0000'), type: 'image/png' })).body.theme, 'fankurve');
    const fanVersion = (await srv.call('GET', '/api/v1/info')).body.ui.logo;

    // Presets: unknown looks and bad ids are dropped
    s = (await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { themePresets: { nacht: { design: 'dunkel' }, boese: { design: 'x' }, hell: { design: '<script>' } } } })).body;
    assert.deepStrictEqual(s.themePresets.nacht, { design: 'dunkel' });
    assert.deepStrictEqual(s.themePresets.fankurve, { design: 'fanschal' });
    assert.ok(!('boese' in s.themePresets));
    assert.deepStrictEqual(s.themePresets.hell, { design: '' });
    // null clears the preset of a look, also the built-in one
    s = (await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { themePresets: { fankurve: null } } })).body;
    assert.deepStrictEqual(s.themePresets.fankurve, { design: '' });
    assert.deepStrictEqual(s.themePresets.nacht, { design: 'dunkel' });
    await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { themePresets: { fankurve: { design: 'fanschal' } } } });

    // Switching the look switches design and logo
    await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { uiTheme: 'nacht' } });
    info = (await srv.call('GET', '/api/v1/info')).body;
    assert.strictEqual(info.layout.defaultDesign, 'dunkel');
    assert.strictEqual(info.ui.logo, up.body.logo);
    await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { uiTheme: 'standard' } });
    info = (await srv.call('GET', '/api/v1/info')).body;
    assert.strictEqual(info.ui.logo, '');
    assert.notStrictEqual(info.layout.defaultDesign, 'dunkel');
    await srv.call('PUT', '/api/v1/admin/settings', { cookie: admin, body: { uiTheme: 'fankurve' } });
    info = (await srv.call('GET', '/api/v1/info')).body;
    assert.strictEqual(info.ui.logo, fanVersion);
    assert.strictEqual(info.layout.defaultDesign, 'fanschal');

    // Removing the logo of one look leaves the others
    const del = await srv.call('DELETE', '/api/v1/admin/logo?theme=nacht', { cookie: admin });
    assert.deepStrictEqual(del.body, { theme: 'nacht', logo: '', active: fanVersion });
    assert.strictEqual((await srv.call('GET', '/api/v1/logo.png?theme=nacht', { cookie: admin })).status, 404);
    assert.strictEqual((await srv.call('GET', '/api/v1/logo.png')).status, 200);
  } finally {
    srv.stop();
  }
});

test('update from 2.1: an already chosen default design stays, without one the fan look brings the scarf', async () => {
  for (const [chosen, want] of [['stadion', 'stadion'], [null, 'fanschal']]) {
    const srv = await startServer({}, { prefix: 'photobox-presets-up-' });
    srv.stop();
    await new Promise((r) => setTimeout(r, 300));
    const Database = require('better-sqlite3');
    const db = new Database(path.join(srv.dir, 'photobox.db'));
    db.prepare("DELETE FROM settings WHERE key IN ('themePresets','defaultDesign')").run();
    db.prepare(`INSERT INTO settings (key,value) VALUES ('uiTheme','"fankurve"') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    if (chosen) db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('defaultDesign', JSON.stringify(chosen));
    db.close();
    const again = await startServer({}, { dataDir: srv.dir });
    try {
      assert.strictEqual((await again.call('GET', '/api/v1/info')).body.layout.defaultDesign, want);
    } finally {
      again.stop();
    }
  }
});
