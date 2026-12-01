'use strict';
// The box view can be switched off: paired tablets may then not trigger anything, guests still can.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-box-'));
const settings = require('../src/settings');
const { activeParty } = require('../src/db');
const { requireDevice } = require('../src/auth');

function call(device, user) {
  const out = { status: 200, body: null, next: false };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  requireDevice()({ device, user }, res, () => { out.next = true; });
  return out;
}
const box = { id: 'b1', kind: 'box', blocked: 0 };
const gast = () => ({ id: 'g1', kind: 'gast', blocked: 0, party_id: activeParty().id });

test('Box view on: tablet and guest are allowed', () => {
  assert.strictEqual(settings.get('boxEnabled'), true, 'on by default');
  assert.ok(call(box).next);
  assert.ok(call(gast()).next);
});

test('Box view off: tablet is refused, guest and admin are not', () => {
  settings.update({ boxEnabled: false });
  const r = call(box);
  assert.deepStrictEqual([r.next, r.status, r.body.code], [false, 403, 'box_off']);
  assert.ok(call(gast()).next);
  assert.ok(call(null, { role: 'admin', name: 'Admin' }).next);
  settings.update({ boxEnabled: true });
  assert.ok(call(box).next);
});
