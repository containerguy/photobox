'use strict';
// Die Box-Ansicht lässt sich abschalten: gekoppelte Tablets dürfen dann nichts mehr auslösen, Gäste schon.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-box-'));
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

test('Box-Ansicht an: Tablet und Gast dürfen', () => {
  assert.strictEqual(settings.get('boxEnabled'), true, 'Standard ist an');
  assert.ok(call(box).next);
  assert.ok(call(gast()).next);
});

test('Box-Ansicht aus: Tablet wird abgewiesen, Gast und Verwaltung nicht', () => {
  settings.update({ boxEnabled: false });
  const r = call(box);
  assert.deepStrictEqual([r.next, r.status, r.body.code], [false, 403, 'box_off']);
  assert.ok(call(gast()).next);
  assert.ok(call(null, { role: 'admin', name: 'Admin' }).next);
  settings.update({ boxEnabled: true });
  assert.ok(call(box).next);
});
