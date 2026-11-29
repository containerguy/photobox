'use strict';
// Sicherung in die Nextcloud: Anmeldung testen, Ordner durchsuchen, Hochladen mit Warteschlange.
// Als Gegenstelle dient ein kleiner WebDAV-Server im Test, es geht nichts ins Internet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-nc-'));
delete process.env.FOTOBOX_NEXTCLOUD_PASS;
const settings = require('../src/settings');
const nc = require('../src/nextcloud');
const images = require('../src/images');
const { db, now, newId, activeParty } = require('../src/db');

// ---------- Mini-Nextcloud ----------
const USER = 'fotobox';
const KENNWORT = 'app-passwort-nur-im-test';
const FREIGABE = 'aaaaBBBB1111';
const cloud = { files: new Map(), dirs: new Set(['', 'Fotos', 'Fotos/Party Bilder', 'Dokumente', 'Geteilt von Zoë']), fail: 0, calls: [] };
const kopf = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const entry = (href, dir, perm) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${dir ? '<d:collection/>' : ''}</d:resourcetype><oc:permissions>${perm}</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    cloud.calls.push(`${req.method} ${url.pathname}`);
    const send = (code, body = '', type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    const userRoot = `/remote.php/dav/files/${USER}`;
    const shareRoot = `/public.php/dav/files/${FREIGABE}`;
    if (url.pathname === '/ocs/v2.php/cloud/user') {
      if (req.headers.authorization !== kopf('Zoë@Example.org', KENNWORT)) return send(401);
      return send(200, JSON.stringify({ ocs: { data: { id: USER, 'display-name': 'Fotobox Upload' } } }), 'application/json');
    }
    const isUser = url.pathname.startsWith(userRoot);
    const isShare = url.pathname.startsWith(shareRoot);
    if (!isUser && !isShare) return send(404);
    if (isUser && req.headers.authorization !== kopf('Zoë@Example.org', KENNWORT)) return send(401);
    if (isShare && req.headers.authorization !== kopf(FREIGABE, '')) return send(401);
    const rel = decodeURIComponent(url.pathname.slice((isUser ? userRoot : shareRoot).length)).replace(/^\/+|\/+$/g, '');
    if (req.method === 'PROPFIND') {
      if (isShare) return send(403);
      if (!cloud.dirs.has(rel)) return send(404);
      const href = (p) => `${userRoot}/${p.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${p ? '/' : ''}`;
      let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' + entry(href(rel), true, 'RGDNVCK');
      if (req.headers.depth === '1') {
        for (const d of cloud.dirs) if (d && path.posix.dirname(d) === (rel || '.')) xml += entry(href(d), true, d === 'Dokumente' ? 'RG' : d.startsWith('Geteilt') ? 'SRGDNVCK' : 'RGDNVCK');
        xml += entry(`${userRoot}/${rel ? rel + '/' : ''}notiz&amp;co.txt`, false, 'RGDNVW');
      }
      return send(207, xml + '</d:multistatus>', 'application/xml');
    }
    if (req.method === 'MKCOL') {
      if (cloud.dirs.has(rel)) return send(405);
      if (!cloud.dirs.has(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel))) return send(409);
      cloud.dirs.add(rel);
      return send(201);
    }
    if (req.method === 'PUT') {
      if (cloud.fail > 0) { cloud.fail--; return send(503); }
      const dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      if (!cloud.dirs.has(dir)) return send(404);
      cloud.files.set((isShare ? 'share:' : '') + rel, Buffer.concat(chunks));
      return send(201);
    }
    send(405);
  });
});
let base;
test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); })));
test.after(() => new Promise((resolve) => server.close(resolve)));

async function addPhoto(no, at) {
  const id = newId();
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#22c55e' } }).jpeg().toBuffer();
  const dims = await images.processUpload(id, jpg, { design: 'klassisch', orientation: 'quer' }, 'Test');
  db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,ip,width,height,created_at,design,orientation,crop_cx,crop_cy,crop_zoom,banner_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, no, activeParty().id, null, 'box', '127.0.0.1', dims.width, dims.height, at, 'klassisch', 'quer', 0.5, 0.5, 1, 'party');
  return id;
}
const drain = async () => { for (let i = 0; i < 40; i++) { await nc.tick(); await new Promise((r) => setTimeout(r, 25)); if (!nc.status().waiting) return; } };

test('Adresse, Ordner und Freigabelink werden geprüft', () => {
  assert.strictEqual(nc.cleanUrl(' https://cloud.example.org/ '), 'https://cloud.example.org');
  assert.strictEqual(nc.cleanUrl('https://example.org/nextcloud/'), 'https://example.org/nextcloud');
  assert.throws(() => nc.cleanUrl('http://cloud.example.org'), /https/);
  assert.throws(() => nc.cleanUrl('https://user:geheim@cloud.example.org'), /Zugangsdaten/);
  assert.throws(() => nc.cleanUrl('file:///etc/passwd'), /https/);
  assert.throws(() => nc.cleanUrl('kein link'), /gültige Adresse/);
  assert.strictEqual(nc.cleanFolder('/Fotos//Party 2026/'), 'Fotos/Party 2026');
  assert.throws(() => nc.cleanFolder('Fotos/../../etc'), /Ungültig/);
  assert.deepStrictEqual(nc.parseShare('https://cloud.example.org/index.php/s/aaaaBBBB1111'), { base: 'https://cloud.example.org', token: 'aaaaBBBB1111' });
  assert.deepStrictEqual(nc.parseShare('https://example.org/nc/s/aaaaBBBB1111'), { base: 'https://example.org/nc', token: 'aaaaBBBB1111' });
  assert.throws(() => nc.parseShare('https://cloud.example.org/apps/files'), /Freigabelink/);
});

test('Passwort liegt verschlüsselt in der Datenbank und wird nie zurückgegeben', () => {
  const v = nc.save({ mode: 'user', url: base, user: 'Zoë@Example.org', pass: KENNWORT });
  assert.strictEqual(v.passSet, true);
  assert.ok(!JSON.stringify(v).includes(KENNWORT));
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'nextcloud'").get().value;
  assert.ok(!stored.includes(KENNWORT), 'nicht im Klartext gespeichert');
  assert.strictEqual(nc.open(nc.raw().pass), KENNWORT);
  assert.strictEqual(nc.open('v1.kaputt.kaputt.kaputt'), '');
  assert.ok(!('nextcloud' in settings.publicView()));
  // Über die allgemeinen Einstellungen lässt sich nichts unterschieben, ein leeres Passwortfeld ändert nichts
  settings.update({ nextcloud: { url: 'https://boese.example' } });
  nc.save({ pass: '' });
  assert.strictEqual(nc.view().url, base);
  assert.strictEqual(nc.open(nc.raw().pass), KENNWORT);
});

test('Anmeldung testen: richtige Daten, falsches Passwort, falsche Adresse', async () => {
  const ok = await nc.test();
  assert.match(ok.text, /Angemeldet als Fotobox Upload/);
  assert.strictEqual(nc.raw().userId, USER, 'interne Kennung gemerkt (weicht vom Anmeldenamen ab)');
  nc.save({ pass: 'falsch' });
  await assert.rejects(nc.test(), /Anmeldung abgelehnt/);
  nc.save({ url: 'http://127.0.0.1:1', pass: KENNWORT });
  await assert.rejects(nc.test(), /nicht erreichbar/);
  nc.save({ url: base });
  await nc.test();
});

test('Ordner durchsuchen: Unterordner, geteilte Ordner, Schreibrecht, Sonderzeichen', async () => {
  const root = await nc.folders('');
  assert.deepStrictEqual(root.folders.map((f) => f.name), ['Dokumente', 'Fotos', 'Geteilt von Zoë']);
  assert.strictEqual(root.parent, null);
  assert.strictEqual(root.folders.find((f) => f.name === 'Dokumente').writable, false);
  assert.strictEqual(root.folders.find((f) => f.name === 'Geteilt von Zoë').shared, true);
  const sub = await nc.folders('Fotos');
  assert.deepStrictEqual(sub.folders.map((f) => f.path), ['Fotos/Party Bilder']);
  assert.strictEqual(sub.parent, '');
  assert.strictEqual((await nc.folders('Fotos/Party Bilder')).parent, 'Fotos');
  await assert.rejects(nc.folders('Gibt es nicht'), /nicht gefunden/);
  await assert.rejects(nc.folders('../x'), /Ungültig/);
});

test('Hochladen: Original ohne Banner in den Tagesordner, Vortag bis 5 Uhr', async () => {
  nc.save({ enabled: true, folder: 'Fotos/Party Bilder', dayFolders: true });
  const a = await addPhoto(1, Date.parse('2026-12-03T23:00:00+01:00'));
  const b = await addPhoto(2, Date.parse('2026-12-04T04:00:00+01:00'));
  nc.enqueue(a); nc.enqueue(b); nc.enqueue(a);
  await drain();
  const names = [...cloud.files.keys()].sort();
  assert.deepStrictEqual(names, [
    `Fotos/Party Bilder/2026-12-03 Party/fotobox-0001-${a.slice(0, 8)}.jpg`,
    `Fotos/Party Bilder/2026-12-03 Party/fotobox-0002-${b.slice(0, 8)}.jpg`,
  ]);
  assert.ok(cloud.files.get(names[0]).equals(fs.readFileSync(images.filePath(a, 'orig'))), 'hochgeladen wird das Original ohne Banner');
  assert.ok(!cloud.files.get(names[0]).equals(fs.readFileSync(images.filePath(a, 'print'))));
  const st = nc.status();
  assert.deepStrictEqual([st.done, st.waiting, st.failed], [2, 0, 0]);
});

test('Nextcloud nicht erreichbar: Foto bleibt in der Warteschlange und kommt später an', async () => {
  cloud.fail = 1;
  const c = await addPhoto(3, now());
  nc.enqueue(c);
  await nc.tick();
  await new Promise((r) => setTimeout(r, 100));
  let st = nc.status();
  assert.strictEqual(st.waiting, 1);
  assert.match(st.lastError, /Fehler \(503\)/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 'nextcloud' AND detail LIKE '%klappt nicht%'").get().c, 1);
  assert.strictEqual(nc.retry(), 1);
  await drain();
  st = nc.status();
  assert.deepStrictEqual([st.done, st.waiting, st.lastError], [3, 0, '']);
});

test('Ausgeschaltet wird nichts eingereiht, gelöschte Fotos werden übersprungen, Nachholen reiht alle ein', async () => {
  nc.save({ enabled: false });
  const d = await addPhoto(4, now());
  nc.enqueue(d);
  assert.strictEqual(nc.status().waiting, 0);
  nc.save({ enabled: true });
  const e = await addPhoto(5, now());
  db.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').run(e);
  db.prepare("INSERT INTO cloud_uploads (photo_id,status,tries,next_try,created_at) VALUES (?, 'wartet', 0, 0, ?)").run(e, now());
  assert.strictEqual(nc.backfill(), 1);
  await drain();
  assert.deepStrictEqual([nc.status().done, nc.status().waiting], [4, 0]);
});

test('Freigabelink: Upload ohne Unterordner, Datum und Party im Dateinamen', async () => {
  nc.save({ mode: 'share', shareUrl: `${base}/index.php/s/${FREIGABE}` });
  const t = await nc.test();
  assert.match(t.text, /Freigabelink erreichbar/);
  const f = await addPhoto(6, Date.parse('2026-12-31T23:30:00+01:00'));
  nc.enqueue(f);
  await drain();
  assert.ok(cloud.files.has(`share:2026-12-31_Party_fotobox-0006-${f.slice(0, 8)}.jpg`), [...cloud.files.keys()].join('\n'));
  await assert.rejects(nc.folders(''), /nur mit einem Benutzer/);
  nc.save({ shareUrl: `${base}/s/GibtEsNicht99` });
  await assert.rejects(nc.test(), /Passwort|nicht gefunden/);
});

test('Antwort der Nextcloud lesen: mit und ohne Präfix, kaputte Einträge werden übersprungen', () => {
  const xml = '<multistatus><response><href>/dav/A%20B/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response><response><href>/dav/%E0%A4%A</href></response><d:response><d:href>https://cloud.example.org/dav/x.txt</d:href></d:response></multistatus>';
  assert.deepStrictEqual(nc.parseMultistatus(xml), [{ path: '/dav/A B/', dir: true, permissions: '' }, { path: '/dav/x.txt', dir: false, permissions: '' }]);
});
