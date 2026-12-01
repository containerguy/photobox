'use strict';
// Disk space warning (one mail per level) and changing the banner of saved photos afterwards.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-disk-'));
const settings = require('../src/settings');
const disk = require('../src/disk');
const images = require('../src/images');
const { db, now, newId, activeParty } = require('../src/db');

const GB = 1024 ** 3;
const at = (freePct) => () => ({ total: 100 * GB, free: freePct * GB, freePct });

test('Levels: warning, critical, and no flickering at the limit', () => {
  const t = { warn: 15, crit: 5 };
  assert.strictEqual(disk.levelFor(23, t), 0);
  assert.strictEqual(disk.levelFor(14.9, t), 1);
  assert.strictEqual(disk.levelFor(4.9, t), 2);
  assert.strictEqual(disk.levelFor(16, t, 1), 1, 'the warning only counts as resolved from 17 %');
  assert.strictEqual(disk.levelFor(17, t, 1), 0);
  assert.strictEqual(disk.levelFor(6, t, 2), 2);
  assert.strictEqual(disk.levelFor(8, t, 2), 1);
  assert.strictEqual(disk.levelFor(1, { warn: 0, crit: 0 }), 0, '0 = off');
  assert.deepStrictEqual(disk.thresholds({ diskWarnFreePct: 10, diskCritFreePct: 30 }), { warn: 10, crit: 10 });
});

test('One mail per level, a new mail only after the all-clear', async () => {
  const sent = [];
  const send = async (subject, text) => { sent.push({ subject, text }); return true; };
  await disk.check(send, at(40));
  assert.strictEqual(sent.length, 0);
  await disk.check(send, at(12));
  await disk.check(send, at(11));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].subject, /running low/);
  assert.match(sent[0].text, /12\.0 GB of 100\.0 GB/);
  const de = disk.mailText({ level: 1, freeText: '12,0 GB', totalText: '100,0 GB', freePct: 12.5, warnPct: 15, critPct: 5 }, 'de');
  assert.match(de.subject, /wird knapp/);
  assert.match(de.text, /12,0 GB von 100,0 GB \(12,5 %\)/);
  await disk.check(send, at(3));
  await disk.check(send, at(3));
  assert.strictEqual(sent.length, 2);
  assert.match(sent[1].subject, /almost full/);
  await disk.check(send, at(50));
  assert.strictEqual(settings.get('diskLevel'), 0);
  await disk.check(send, at(10));
  assert.strictEqual(sent.length, 3);
  await disk.check(send, at(50));
});

test('Mail fails: the level stays open and is retried next time', async () => {
  let tries = 0;
  await disk.check(async () => { tries++; throw new Error('SMTP gone'); }, at(10));
  await disk.check(async () => { tries++; return false; }, at(10));
  assert.strictEqual(settings.get('diskLevel'), 0);
  await disk.check(async () => { tries++; return true; }, at(10));
  assert.strictEqual(tries, 3);
  assert.strictEqual(settings.get('diskLevel'), 1);
  const logged = db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 'speicher' AND detail LIKE '%mail not sent%'").get().c;
  assert.strictEqual(logged, 1, 'failed attempts are not logged every time');
  await disk.check(async () => true, at(50));
});

test('Settings: thresholds and recipient are checked, the level cannot be set from outside', () => {
  settings.update({ diskWarnFreePct: 95, diskCritFreePct: 3, diskWarnMail: 'no mail', diskLevel: 2 });
  assert.strictEqual(settings.get('diskWarnFreePct'), 15);
  assert.strictEqual(settings.get('diskCritFreePct'), 3);
  assert.strictEqual(settings.get('diskWarnMail'), '');
  assert.strictEqual(settings.get('diskLevel'), 0);
  settings.update({ diskWarnMail: 'admin@example.org' });
  assert.strictEqual(settings.get('diskWarnMail'), 'admin@example.org');
  for (const bad of ['a@b', 'a@@b.de', 'a b@c.de', 'a@b.de,c@d.de', '<a@b.de>']) {
    settings.update({ diskWarnMail: bad });
    assert.strictEqual(settings.get('diskWarnMail'), 'admin@example.org', bad);
  }
  assert.ok(disk.status().known);
});

// ---------- Changing the banner afterwards ----------
function router() {
  const r = require('../src/routes/admin');
  const find = (method, p) => r.stack.find((l) => l.route && l.route.path === p && l.route.methods[method]).route.stack.at(-1).handle;
  return { layout: find('patch', '/photos/:id/layout'), detail: find('get', '/photos/:id') };
}
function call(handler, req) {
  return new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
    handler({ user: { name: 'Admin', role: 'admin' }, ip: '127.0.0.1', query: {}, body: {}, ...req }, res);
  });
}

test('Admin changes and removes the banner: the print is re-rendered from the original', async () => {
  const id = newId();
  const party = activeParty();
  const jpg = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#3b82f6' } }).jpeg().toBuffer();
  const dims = await images.processUpload(id, jpg, { design: 'klassisch', orientation: 'quer' }, 'Test');
  db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,ip,width,height,created_at,design,orientation,crop_cx,crop_cy,crop_zoom,banner_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, 1, party.id, null, 'box', '127.0.0.1', dims.width, dims.height, now(), 'klassisch', 'quer', 0.5, 0.5, 1, 'party');
  const { layout, detail } = router();
  const orig = fs.readFileSync(images.filePath(id, 'orig'));
  const before = fs.readFileSync(images.filePath(id, 'print'));
  const corner = async () => (await sharp(images.filePath(id, 'print')).extract({ left: 20, top: 1220, width: 8, height: 8 }).raw().toBuffer())[0];
  assert.ok(await corner() > 200, 'with banner the bottom edge is white');

  let r = await call(layout, { params: { id }, body: { design: 'ohne' } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.body.layout.design, 'ohne');
  assert.ok(await corner() < 120, 'without banner the photo reaches the edge');
  assert.ok(!fs.readFileSync(images.filePath(id, 'print')).equals(before));
  assert.ok(fs.readFileSync(images.filePath(id, 'orig')).equals(orig), 'the original stays unchanged');

  // A design guests may not choose can still be set by the admin
  settings.update({ designs: ['klassisch'] });
  r = await call(layout, { params: { id }, body: { design: 'halloween', orientation: 'hoch', text: 'datum' } });
  assert.deepStrictEqual([r.body.layout.design, r.body.layout.orientation, r.body.layout.text], ['halloween', 'hoch', 'datum']);
  const meta = await sharp(images.filePath(id, 'print')).metadata();
  assert.ok(meta.height > meta.width, 'portrait');

  // Unknown values change nothing
  r = await call(layout, { params: { id }, body: { design: '../../etc', orientation: 'diagonal', text: 'x' } });
  assert.deepStrictEqual([r.body.layout.design, r.body.layout.orientation, r.body.layout.text], ['halloween', 'hoch', 'datum']);
  const row = db.prepare('SELECT layout_v, design FROM photos WHERE id = ?').get(id);
  assert.strictEqual(row.layout_v, 3);

  const d = await call(detail, { params: { id } });
  assert.strictEqual(d.body.layout.design, 'halloween');
  assert.match(d.body.printUrl, /v=3$/);
  assert.ok(d.body.editor.designs.length >= 11);
  assert.strictEqual((await call(layout, { params: { id: 'doesnotexist' }, body: {} })).code, 404);
  const log = db.prepare("SELECT detail FROM events WHERE action = 'abzug' ORDER BY id").all().map((e) => e.detail);
  assert.strictEqual(log[0], 'Banner removed');
  assert.match(log[1], /Halloween, portrait, date only/);
});
