'use strict';
// Integrations and features can be switched on and off in the admin area; switched off, they are closed in the API too.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { startServer } = require('./helpers/server');

let srv;
test.before(async () => { srv = await startServer({}, { prefix: 'photobox-integrations-' }); });
test.after(() => srv.stop());

const jpeg = () => sharp({ create: { width: 400, height: 300, channels: 3, background: '#3366aa' } }).jpeg().toBuffer();
async function guestWithPhoto() {
  const code = srv.db.prepare('SELECT code FROM parties WHERE active = 1').get().code;
  const j = await srv.call('POST', '/api/v1/devices/join', { body: { code } });
  const up = await srv.call('POST', '/api/v1/photos', { token: j.body.token, raw: await jpeg(), type: 'image/jpeg' });
  assert.strictEqual(up.status, 200);
  return { token: j.body.token, id: up.body.id };
}

test('the list shows all integrations, only for the admin', async () => {
  const cookie = srv.login('admin');
  const r = await srv.call('GET', '/api/v1/admin/integrations', { cookie });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.integrations.map((x) => x.id), ['login', 'cloud', 'print', 'mail', 'box']);
  const byId = Object.fromEntries(r.body.integrations.map((x) => [x.id, x]));
  assert.deepStrictEqual([byId.print.on, byId.mail.on, byId.box.on, byId.cloud.on], [true, true, true, false]);
  assert.strictEqual(byId.cloud.provider, 'nextcloud');
  assert.strictEqual((await srv.call('GET', '/api/v1/admin/integrations', { cookie: srv.login('helfer') })).status, 403);
  assert.strictEqual((await srv.call('PUT', '/api/v1/admin/integrations/print', { cookie: srv.login('helfer'), body: { on: false } })).status, 403);
  assert.strictEqual((await srv.call('PUT', '/api/v1/admin/integrations/nope', { cookie, body: { on: false } })).status, 400);
});

test('printing switched off: no print jobs, the guest page knows it', async () => {
  const cookie = srv.login('admin');
  const g = await guestWithPhoto();
  const off = await srv.call('PUT', '/api/v1/admin/integrations/print', { cookie, body: { on: false } });
  assert.strictEqual(off.status, 200);
  assert.strictEqual(off.body.integrations.find((x) => x.id === 'print').on, false);
  assert.strictEqual((await srv.call('GET', '/api/v1/info', { token: g.token })).body.print, false);
  const before = srv.db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c;
  const p = await srv.call('POST', `/api/v1/photos/${g.id}/print`, { token: g.token, body: { copies: 1 } });
  assert.deepStrictEqual([p.status, p.body.code], [403, 'off']);
  assert.strictEqual((await srv.call('POST', `/api/v1/admin/photos/${g.id}/reprint`, { cookie, body: { copies: 1 } })).status, 403);
  assert.strictEqual(srv.db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, before);
  // Saving the other settings does not switch it back on
  await srv.call('PUT', '/api/v1/admin/settings', { cookie, body: { features: { print: true }, maxCopies: 2 } });
  assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.print, false);
  await srv.call('PUT', '/api/v1/admin/integrations/print', { cookie, body: { on: true } });
  assert.strictEqual((await srv.call('POST', `/api/v1/photos/${g.id}/print`, { token: g.token, body: { copies: 1 } })).status, 200);
});

test('mail switched off: guests and admin cannot send photos', async () => {
  const cookie = srv.login('admin');
  const g = await guestWithPhoto();
  assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.mail, true, 'dry run counts as set up');
  await srv.call('PUT', '/api/v1/admin/integrations/mail', { cookie, body: { on: false } });
  assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.mail, false);
  assert.strictEqual((await srv.call('POST', `/api/v1/photos/${g.id}/mail`, { token: g.token, body: { recipients: ['a@example.org'] } })).status, 403);
  assert.strictEqual((await srv.call('POST', `/api/v1/admin/photos/${g.id}/mail`, { cookie, body: { to: 'a@example.org' } })).status, 403);
  await srv.call('PUT', '/api/v1/admin/integrations/mail', { cookie, body: { on: true } });
  assert.strictEqual((await srv.call('POST', `/api/v1/photos/${g.id}/mail`, { token: g.token, body: { recipients: ['a@example.org'] } })).status, 200);
});

test('box view and cloud backup switch via the same list', async () => {
  const cookie = srv.login('admin');
  await srv.call('PUT', '/api/v1/admin/integrations/box', { cookie, body: { on: false } });
  assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.box, false);
  await srv.call('PUT', '/api/v1/admin/integrations/box', { cookie, body: { on: true } });
  assert.strictEqual((await srv.call('GET', '/api/v1/info')).body.box, true);
  const c = await srv.call('PUT', '/api/v1/admin/integrations/cloud', { cookie, body: { on: true } });
  const cloud = c.body.integrations.find((x) => x.id === 'cloud');
  assert.deepStrictEqual([cloud.on, cloud.ready], [true, false], 'on, but not set up yet');
  assert.strictEqual((await srv.call('GET', '/api/v1/admin/nextcloud', { cookie })).body.config.enabled, true);
  await srv.call('PUT', '/api/v1/admin/integrations/cloud', { cookie, body: { on: false } });
});
