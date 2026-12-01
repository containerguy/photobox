'use strict';
// Backup to a Nextcloud: test credentials, browse folders, upload with a queue.
// A small WebDAV server inside the test acts as the counterpart; nothing goes to the internet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-nc-'));
delete process.env.PHOTOBOX_NEXTCLOUD_PASS;
const settings = require('../src/settings');
const nc = require('../src/nextcloud');
const images = require('../src/images');
const { db, now, newId, activeParty } = require('../src/db');

// ---------- Mini-Nextcloud ----------
const USER = 'photobox';
const APP_PASS = 'app-password-test-only';
const SHARE = 'aaaaBBBB1111';
const cloud = { files: new Map(), dirs: new Set(['', 'Photos', 'Photos/Party Pictures', 'Documents', 'Shared by Zoë']), fail: 0, calls: [] };
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const entry = (href, dir, perm) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${dir ? '<d:collection/>' : ''}</d:resourcetype><oc:permissions>${perm}</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    cloud.calls.push(`${req.method} ${url.pathname}`);
    const send = (code, body = '', type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    const userRoot = `/remote.php/dav/files/${USER}`;
    const shareRoot = `/public.php/dav/files/${SHARE}`;
    if (url.pathname === '/ocs/v2.php/cloud/user') {
      if (req.headers.authorization !== basic('Zoë@Example.org', APP_PASS)) return send(401);
      return send(200, JSON.stringify({ ocs: { data: { id: USER, 'display-name': 'Photobox Upload' } } }), 'application/json');
    }
    const isUser = url.pathname.startsWith(userRoot);
    const isShare = url.pathname.startsWith(shareRoot);
    if (!isUser && !isShare) return send(404);
    if (isUser && req.headers.authorization !== basic('Zoë@Example.org', APP_PASS)) return send(401);
    if (isShare && req.headers.authorization !== basic(SHARE, '')) return send(401);
    const rel = decodeURIComponent(url.pathname.slice((isUser ? userRoot : shareRoot).length)).replace(/^\/+|\/+$/g, '');
    if (req.method === 'PROPFIND') {
      if (isShare) return send(403);
      if (!cloud.dirs.has(rel)) return send(404);
      const href = (p) => `${userRoot}/${p.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${p ? '/' : ''}`;
      let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' + entry(href(rel), true, 'RGDNVCK');
      if (req.headers.depth === '1') {
        for (const d of cloud.dirs) if (d && path.posix.dirname(d) === (rel || '.')) xml += entry(href(d), true, d === 'Documents' ? 'RG' : d.startsWith('Shared') ? 'SRGDNVCK' : 'RGDNVCK');
        xml += entry(`${userRoot}/${rel ? rel + '/' : ''}note&amp;co.txt`, false, 'RGDNVW');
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

test('Address, folder and share link are checked', () => {
  assert.strictEqual(nc.cleanUrl(' https://cloud.example.org/ '), 'https://cloud.example.org');
  assert.strictEqual(nc.cleanUrl('https://example.org/nextcloud/'), 'https://example.org/nextcloud');
  assert.throws(() => nc.cleanUrl('http://cloud.example.org'), /https/);
  assert.throws(() => nc.cleanUrl('https://user:secret@cloud.example.org'), /credentials/);
  assert.throws(() => nc.cleanUrl('file:///etc/passwd'), /https/);
  assert.throws(() => nc.cleanUrl('no link'), /valid address/);
  assert.strictEqual(nc.cleanFolder('/Photos//Party 2026/'), 'Photos/Party 2026');
  assert.throws(() => nc.cleanFolder('Photos/../../etc'), /Invalid/);
  assert.deepStrictEqual(nc.parseShare('https://cloud.example.org/index.php/s/aaaaBBBB1111'), { base: 'https://cloud.example.org', token: 'aaaaBBBB1111' });
  assert.deepStrictEqual(nc.parseShare('https://example.org/nc/s/aaaaBBBB1111'), { base: 'https://example.org/nc', token: 'aaaaBBBB1111' });
  assert.throws(() => nc.parseShare('https://cloud.example.org/apps/files'), /share link/);
});

test('The password is stored encrypted and never returned', () => {
  const v = nc.save({ mode: 'user', url: base, user: 'Zoë@Example.org', pass: APP_PASS });
  assert.strictEqual(v.passSet, true);
  assert.ok(!JSON.stringify(v).includes(APP_PASS));
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'nextcloud'").get().value;
  assert.ok(!stored.includes(APP_PASS), 'not stored in plain text');
  assert.strictEqual(nc.open(nc.raw().pass), APP_PASS);
  assert.strictEqual(nc.open('v1.broken.broken.broken'), '');
  assert.ok(!('nextcloud' in settings.publicView()));
  // Nothing can be slipped in via the general settings, an empty password field changes nothing
  settings.update({ nextcloud: { url: 'https://evil.example' } });
  nc.save({ pass: '' });
  assert.strictEqual(nc.view().url, base);
  assert.strictEqual(nc.open(nc.raw().pass), APP_PASS);
});

test('Test credentials: right data, wrong password, wrong address', async () => {
  const ok = await nc.test();
  assert.match(ok.text, /Signed in as Photobox Upload/);
  assert.strictEqual(nc.raw().userId, USER, 'internal id remembered (differs from the login name)');
  nc.save({ pass: 'wrong' });
  await assert.rejects(nc.test(), /Sign-in refused/);
  nc.save({ url: 'http://127.0.0.1:1', pass: APP_PASS });
  await assert.rejects(nc.test(), /not reachable/);
  nc.save({ url: base });
  await nc.test();
});

test('Browse folders: subfolders, shared folders, write permission, special characters', async () => {
  const root = await nc.folders('');
  assert.deepStrictEqual(root.folders.map((f) => f.name), ['Documents', 'Photos', 'Shared by Zoë']);
  assert.strictEqual(root.parent, null);
  assert.strictEqual(root.folders.find((f) => f.name === 'Documents').writable, false);
  assert.strictEqual(root.folders.find((f) => f.name === 'Shared by Zoë').shared, true);
  const sub = await nc.folders('Photos');
  assert.deepStrictEqual(sub.folders.map((f) => f.path), ['Photos/Party Pictures']);
  assert.strictEqual(sub.parent, '');
  assert.strictEqual((await nc.folders('Photos/Party Pictures')).parent, 'Photos');
  await assert.rejects(nc.folders('Does not exist'), /not found/);
  await assert.rejects(nc.folders('../x'), /Invalid/);
});

test('Upload: original without banner into the day folder, previous day until 5 am', async () => {
  nc.save({ enabled: true, folder: 'Photos/Party Pictures', dayFolders: true });
  const a = await addPhoto(1, Date.parse('2026-12-03T23:00:00+01:00'));
  const b = await addPhoto(2, Date.parse('2026-12-04T04:00:00+01:00'));
  nc.enqueue(a); nc.enqueue(b); nc.enqueue(a);
  await drain();
  const names = [...cloud.files.keys()].sort();
  assert.deepStrictEqual(names, [
    `Photos/Party Pictures/2026-12-03 Party/photobox-0001-${a.slice(0, 8)}.jpg`,
    `Photos/Party Pictures/2026-12-03 Party/photobox-0002-${b.slice(0, 8)}.jpg`,
  ]);
  assert.ok(cloud.files.get(names[0]).equals(fs.readFileSync(images.filePath(a, 'orig'))), 'the original without banner is uploaded');
  assert.ok(!cloud.files.get(names[0]).equals(fs.readFileSync(images.filePath(a, 'print'))));
  const st = nc.status();
  assert.deepStrictEqual([st.done, st.waiting, st.failed], [2, 0, 0]);
});

test('Nextcloud unreachable: the photo stays queued and arrives later', async () => {
  cloud.fail = 1;
  const c = await addPhoto(3, now());
  nc.enqueue(c);
  await nc.tick();
  await new Promise((r) => setTimeout(r, 100));
  let st = nc.status();
  assert.strictEqual(st.waiting, 1);
  assert.match(st.lastError, /error \(503\)/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 'nextcloud' AND detail LIKE '%upload%fails%'").get().c, 1);
  assert.strictEqual(nc.retry(), 1);
  await drain();
  st = nc.status();
  assert.deepStrictEqual([st.done, st.waiting, st.lastError], [3, 0, '']);
});

test('Switched off nothing is queued, deleted photos are skipped, backfill queues all', async () => {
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

test('Share link: upload without subfolders, date and party in the file name', async () => {
  nc.save({ mode: 'share', shareUrl: `${base}/index.php/s/${SHARE}` });
  const t = await nc.test();
  assert.match(t.text, /Share link reachable/);
  const f = await addPhoto(6, Date.parse('2026-12-31T23:30:00+01:00'));
  nc.enqueue(f);
  await drain();
  assert.ok(cloud.files.has(`share:2026-12-31_Party_photobox-0006-${f.slice(0, 8)}.jpg`), [...cloud.files.keys()].join('\n'));
  await assert.rejects(nc.folders(''), /only be browsed with a user/);
  nc.save({ shareUrl: `${base}/s/DoesNotExist99` });
  await assert.rejects(nc.test(), /password|not found/);
});

test('Read the Nextcloud response: with and without prefix, broken entries are skipped', () => {
  const xml = '<multistatus><response><href>/dav/A%20B/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response><response><href>/dav/%E0%A4%A</href></response><d:response><d:href>https://cloud.example.org/dav/x.txt</d:href></d:response></multistatus>';
  assert.deepStrictEqual(nc.parseMultistatus(xml), [{ path: '/dav/A B/', dir: true, permissions: '' }, { path: '/dav/x.txt', dir: false, permissions: '' }]);
});
