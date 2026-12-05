'use strict';
// Own logo: upload only as admin, only real pixel images, appears in the designs with a logo slot and nowhere else.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-logo-'));
const designs = require('../src/designs');
const images = require('../src/images'); // sets up the fonts, so before sharp
const logo = require('../src/logo');
const sharp = require('sharp');
const { startServer } = require('./helpers/server');

const ID = 'cd'.repeat(12);
const solid = (w, h, background, format = 'png') => sharp({ create: { width: w, height: h, channels: 4, background } })[format]().toBuffer();
const pixel = async (file, x, y) => [...(await sharp(file).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())].slice(0, 3);
const near = (px, rgb, tol = 40) => px.every((v, i) => Math.abs(v - rgb[i]) <= tol);
// Pure green logo: easy to find on the print, no design uses this color
const GREEN = [0, 200, 0];

test('only PNG, JPEG or WebP; SVG and garbage are refused', async () => {
  await assert.rejects(logo.set(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')), /PNG, JPEG or WebP/);
  await assert.rejects(logo.set(Buffer.from('not an image')));
  await assert.rejects(logo.set(Buffer.alloc(0)), /No image/);
  assert.strictEqual(logo.version(), '');
});

test('the logo is scaled down, stored as PNG and appears only in the designs with a logo slot', async () => {
  const photo = await solid(1600, 1200, '#3355aa', 'jpeg');
  // Without a logo the fan designs render as well (neutral shapes)
  for (const d of ['fanschal', 'stadion']) await images.processUpload(ID, photo, { design: d, orientation: 'quer' }, 'Party · 04.12.2026');

  const l = await logo.set(await solid(2000, 1000, { r: 0, g: 200, b: 0, alpha: 1 }, 'webp'));
  assert.match(l.version, /^[0-9a-f]{12}$/);
  assert.deepStrictEqual([l.w, l.h], [800, 400]);
  assert.strictEqual((await sharp(l.png).metadata()).format, 'png');
  assert.ok(fs.existsSync(path.join(process.env.PHOTOBOX_DATA_DIR, 'logos', 'standard.png')));

  assert.ok(designs.DESIGNS.filter((d) => d.logo).map((d) => d.id).join() === 'fanschal,stadion');
  for (const d of designs.DESIGNS) {
    const svg = designs.overlaySvg(d.id, 'quer', 'Party', l);
    assert.strictEqual(svg.includes('data:image/png;base64,'), !!d.logo, d.id);
  }
  // A long text never runs into the logo: then the design leaves the logo out
  const long = 'SOMMERFEST FC MUSTERSTADT UND FREUNDE · 04.12.2026';
  for (const d of ['fanschal', 'stadion']) for (const o of designs.ORIENTATIONS) {
    assert.ok(designs.overlaySvg(d, o, 'Party · 04.12.2026', l).includes('data:image/png'), `${d} ${o} short text with logo`);
    if (d === 'stadion' && o === 'quer') continue; // wide enough for this text next to the logo
    assert.ok(!designs.overlaySvg(d, o, long, l).includes('data:image/png'), `${d} ${o} long text without logo`);
  }
  // Stadium: logo at the left of the banner below the photo
  await images.processUpload(ID, photo, { design: 'stadion', orientation: 'quer' }, 'Party · 04.12.2026');
  const r = designs.get('stadion').rect('quer');
  const y = Math.round((r.y + r.h + 26 + 1248 - 34) / 2);
  assert.ok(near(await pixel(images.filePath(ID, 'print'), r.x + 60, y), GREEN), 'logo on the stadium print');
  // Scarf, both orientations: the green logo is somewhere in the banner row
  for (const o of ['quer', 'hoch']) {
    await images.processUpload(ID, photo, { design: 'fanschal', orientation: o }, 'Party · 04.12.2026');
    const { w, h } = designs.SIZES[o];
    const row = await sharp(images.filePath(ID, 'print')).extract({ left: 0, top: h - 95, width: w, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    let found = false;
    for (let x = 0; x < w && !found; x++) found = near([...row.data.subarray(x * row.info.channels, x * row.info.channels + 3)], GREEN, 30);
    assert.ok(found, `logo on the scarf print (${o})`);
  }
  // Other designs stay as they are
  await images.processUpload(ID, photo, { design: 'dunkel', orientation: 'quer' }, 'Party');
  assert.ok(near(await pixel(images.filePath(ID, 'print'), 60, 1248 - 75), [17, 17, 17]));

  // A new logo changes the print at once (no stale cached layer)
  await logo.set(await solid(400, 400, '#0000ff'));
  await images.processUpload(ID, photo, { design: 'stadion', orientation: 'quer' }, 'Party · 04.12.2026');
  assert.ok(near(await pixel(images.filePath(ID, 'print'), r.x + 60, y), [0, 0, 255]), 'new logo');
  logo.remove();
  assert.strictEqual(logo.version(), '');
  assert.strictEqual(logo.get(), null);
});

test('API: upload and removal only as admin, logo readable for everyone, version in /info', async () => {
  const srv = await startServer({}, { prefix: 'photobox-logo-srv-' });
  try {
    const png = await solid(300, 200, '#E32221');
    assert.strictEqual((await srv.call('GET', '/api/v1/logo.png')).status, 404);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/logo', { raw: png, type: 'image/png' })).status, 401);
    const helper = srv.login('helfer');
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/logo', { cookie: helper, raw: png, type: 'image/png' })).status, 403);
    const admin = srv.login('admin');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    assert.notStrictEqual((await srv.call('PUT', '/api/v1/admin/logo', { cookie: admin, raw: svg, type: 'image/svg+xml' })).status, 200);
    assert.strictEqual((await srv.call('PUT', '/api/v1/admin/logo', { cookie: admin, raw: svg, type: 'image/png' })).status, 400);
    const up = await srv.call('PUT', '/api/v1/admin/logo', { cookie: admin, raw: png, type: 'image/png' });
    assert.strictEqual(up.status, 200);
    assert.match(up.body.logo, /^[0-9a-f]{12}$/);
    const info = await srv.call('GET', '/api/v1/info');
    assert.strictEqual(info.body.ui.logo, up.body.logo);
    const got = await fetch(srv.base + '/api/v1/logo.png?v=' + up.body.logo);
    assert.strictEqual(got.status, 200);
    assert.strictEqual(got.headers.get('content-type'), 'image/png');
    assert.strictEqual((await srv.call('GET', '/api/v1/admin/settings', { cookie: admin })).body.logo, up.body.logo);
    assert.strictEqual((await srv.call('DELETE', '/api/v1/admin/logo', { cookie: helper })).status, 403);
    assert.strictEqual((await srv.call('DELETE', '/api/v1/admin/logo', { cookie: admin })).status, 200);
    assert.strictEqual((await srv.call('GET', '/api/v1/logo.png')).status, 404);
    assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.ui.logo, '');
  } finally {
    srv.stop();
  }
});
