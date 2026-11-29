'use strict';
// Speicherwarnung (eine Mail pro Stufe) und Banner gespeicherter Fotos nachträglich ändern.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-disk-'));
const settings = require('../src/settings');
const disk = require('../src/disk');
const images = require('../src/images');
const { db, now, newId, activeParty } = require('../src/db');

const GB = 1024 ** 3;
const at = (freePct) => () => ({ total: 100 * GB, free: freePct * GB, freePct });

test('Stufen: Warnung, kritisch, und kein Flackern an der Grenze', () => {
  const t = { warn: 15, crit: 5 };
  assert.strictEqual(disk.levelFor(23, t), 0);
  assert.strictEqual(disk.levelFor(14.9, t), 1);
  assert.strictEqual(disk.levelFor(4.9, t), 2);
  assert.strictEqual(disk.levelFor(16, t, 1), 1, 'erst ab 17 % gilt die Warnung als erledigt');
  assert.strictEqual(disk.levelFor(17, t, 1), 0);
  assert.strictEqual(disk.levelFor(6, t, 2), 2);
  assert.strictEqual(disk.levelFor(8, t, 2), 1);
  assert.strictEqual(disk.levelFor(1, { warn: 0, crit: 0 }), 0, '0 = aus');
  assert.deepStrictEqual(disk.thresholds({ diskWarnFreePct: 10, diskCritFreePct: 30 }), { warn: 10, crit: 10 });
});

test('Eine Mail pro Stufe, neue Mail erst nach Entwarnung', async () => {
  const sent = [];
  const send = async (subject, text) => { sent.push({ subject, text }); return true; };
  await disk.check(send, at(40));
  assert.strictEqual(sent.length, 0);
  await disk.check(send, at(12));
  await disk.check(send, at(11));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].subject, /wird knapp/);
  assert.match(sent[0].text, /12,0 GB von 100,0 GB/);
  await disk.check(send, at(3));
  await disk.check(send, at(3));
  assert.strictEqual(sent.length, 2);
  assert.match(sent[1].subject, /fast voll/);
  await disk.check(send, at(50));
  assert.strictEqual(settings.get('diskLevel'), 0);
  await disk.check(send, at(10));
  assert.strictEqual(sent.length, 3);
  await disk.check(send, at(50));
});

test('Mail schlägt fehl: Stufe bleibt offen und wird beim nächsten Mal erneut versucht', async () => {
  let tries = 0;
  await disk.check(async () => { tries++; throw new Error('SMTP weg'); }, at(10));
  await disk.check(async () => { tries++; return false; }, at(10));
  assert.strictEqual(settings.get('diskLevel'), 0);
  await disk.check(async () => { tries++; return true; }, at(10));
  assert.strictEqual(tries, 3);
  assert.strictEqual(settings.get('diskLevel'), 1);
  const logged = db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 'speicher' AND detail LIKE '%nicht verschickt%'").get().c;
  assert.strictEqual(logged, 1, 'Fehlversuche stehen nicht jedes Mal im Protokoll');
  await disk.check(async () => true, at(50));
});

test('Einstellungen: Schwellen und Empfänger werden geprüft, die Stufe ist von außen nicht setzbar', () => {
  settings.update({ diskWarnFreePct: 95, diskCritFreePct: 3, diskWarnMail: 'kein mail', diskLevel: 2 });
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

// ---------- Banner nachträglich ----------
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

test('Admin ändert und entfernt das Banner: Abzug wird aus dem Original neu erzeugt', async () => {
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
  assert.ok(await corner() > 200, 'mit Banner ist der untere Rand weiß');

  let r = await call(layout, { params: { id }, body: { design: 'ohne' } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.body.layout.design, 'ohne');
  assert.ok(await corner() < 120, 'ohne Banner reicht das Foto bis zum Rand');
  assert.ok(!fs.readFileSync(images.filePath(id, 'print')).equals(before));
  assert.ok(fs.readFileSync(images.filePath(id, 'orig')).equals(orig), 'das Original bleibt unverändert');

  // Ein Design, das Gäste nicht wählen dürfen, kann der Admin trotzdem setzen
  settings.update({ designs: ['klassisch'] });
  r = await call(layout, { params: { id }, body: { design: 'halloween', orientation: 'hoch', text: 'datum' } });
  assert.deepStrictEqual([r.body.layout.design, r.body.layout.orientation, r.body.layout.text], ['halloween', 'hoch', 'datum']);
  const meta = await sharp(images.filePath(id, 'print')).metadata();
  assert.ok(meta.height > meta.width, 'Hochformat');

  // Unbekannte Werte ändern nichts
  r = await call(layout, { params: { id }, body: { design: '../../etc', orientation: 'schräg', text: 'x' } });
  assert.deepStrictEqual([r.body.layout.design, r.body.layout.orientation, r.body.layout.text], ['halloween', 'hoch', 'datum']);
  const row = db.prepare('SELECT layout_v, design FROM photos WHERE id = ?').get(id);
  assert.strictEqual(row.layout_v, 3);

  const d = await call(detail, { params: { id } });
  assert.strictEqual(d.body.layout.design, 'halloween');
  assert.match(d.body.printUrl, /v=3$/);
  assert.ok(d.body.editor.designs.length >= 11);
  assert.strictEqual((await call(layout, { params: { id: 'gibtsnicht' }, body: {} })).code, 404);
  const log = db.prepare("SELECT detail FROM events WHERE action = 'abzug' ORDER BY id").all().map((e) => e.detail);
  assert.strictEqual(log[0], 'Banner entfernt');
  assert.match(log[1], /Halloween, Hochformat, nur Datum/);
});
