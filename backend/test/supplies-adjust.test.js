'use strict';
// Correcting the print counter by hand: counter, party statistics and log
const test = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers/server');

test('admin corrects the counter after prints from a phone', async (t) => {
  const srv = await startServer({}, { prefix: 'photobox-adjust-' });
  t.after(() => srv.stop());
  const admin = srv.login('admin');
  const helper = srv.login('helfer');
  const party = await srv.call('POST', '/api/v1/admin/parties', { cookie: admin, body: { name: 'Keller' } });
  assert.strictEqual(party.status, 200);
  const before = (await srv.call('GET', '/api/v1/admin/stats', { cookie: admin })).body;

  assert.strictEqual((await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: helper, body: { delta: 3 } })).status, 403);
  for (const delta of [0, 1.5, 'x', 501, -501]) {
    assert.strictEqual((await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: admin, body: { delta } })).status, 400, String(delta));
  }

  const r = await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: admin, body: { delta: 3 } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.setLeft, before.supplies.setLeft - 3);
  assert.strictEqual(r.body.cassetteLeft, before.supplies.cassetteLeft - 3);
  let s = (await srv.call('GET', '/api/v1/admin/stats', { cookie: admin })).body;
  assert.strictEqual(s.counts.prints, before.counts.prints + 3);
  assert.ok(s.activity.some((e) => e.detail && e.detail.startsWith('Counter corrected by hand: +3 prints')));

  // Without party statistics only the counter changes; a negative value undoes
  await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: admin, body: { delta: 2, party: false } });
  s = (await srv.call('GET', '/api/v1/admin/stats', { cookie: admin })).body;
  assert.strictEqual(s.counts.prints, before.counts.prints + 3);
  assert.strictEqual(s.supplies.setLeft, before.supplies.setLeft - 5);
  await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: admin, body: { delta: -10 } });
  s = (await srv.call('GET', '/api/v1/admin/stats', { cookie: admin })).body;
  assert.strictEqual(s.counts.prints, before.counts.prints);
  assert.strictEqual(s.supplies.setLeft, before.supplies.setLeft);

  // Beyond the capacity only the part that fits counts, so the opposite number undoes it exactly
  await srv.call('POST', '/api/v1/admin/supplies/adjust', { cookie: admin, body: { delta: 500 } });
  s = (await srv.call('GET', '/api/v1/admin/stats', { cookie: admin })).body;
  assert.strictEqual(s.supplies.setLeft, 0);
  assert.strictEqual(s.counts.prints, before.counts.prints + before.supplies.setLeft);
  assert.ok(s.activity[0].detail.startsWith(`Counter corrected by hand: +${before.supplies.setLeft} prints`));
});
