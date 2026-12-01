'use strict';
// Back up photos without banner (originals without metadata) to a Nextcloud.
// Two ways: a user with an app password (WebDAV) or a share link with upload permission.
// Uploads run in the background with a queue; the party goes on without internet too.
// The password is stored encrypted in the database or comes from PHOTOBOX_NEXTCLOUD_PASS. It is never returned.

const crypto = require('crypto');
const fs = require('fs');
const cfg = require('./config');
const settings = require('./settings');
const partydate = require('./partydate');
const { db, now, logEvent } = require('./db');
const { filePath } = require('./images');
const features = require('./features');

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const MAX_TRIES = 12;
const DEFAULTS = { enabled: false, mode: 'user', url: '', user: '', userId: '', folder: '', dayFolders: true, shareUrl: '', shareDav: '', pass: '', sharePass: '' };

// ---------- Store the password encrypted (AES-256-GCM, key from the installation secret) ----------
const box = require('./secretbox');
// The context keeps the old project name: changing it would make stored passwords unreadable.
const seal = (plain) => box.seal(plain, 'fotobox-nextcloud');
const open = (sealed) => box.open(sealed, 'fotobox-nextcloud');

// ---------- Settings ----------
function raw() {
  return { ...DEFAULTS, ...(settings.get('nextcloud') || {}) };
}
const envPass = () => process.env.PHOTOBOX_NEXTCLOUD_PASS || '';
function secrets(c = raw()) {
  return { pass: envPass() || open(c.pass), sharePass: open(c.sharePass) };
}

// For the web UI: without passwords
function view() {
  const c = raw();
  return {
    enabled: !!c.enabled, mode: c.mode === 'share' ? 'share' : 'user', url: c.url, user: c.user, folder: c.folder, dayFolders: c.dayFolders !== false,
    shareUrl: c.shareUrl, passSet: !!(envPass() || c.pass), passFromEnv: !!envPass(), sharePassSet: !!c.sharePass,
  };
}

// Check the address: https only (http only for tests against the local machine), no credentials in the address
function cleanUrl(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  let u;
  try { u = new URL(t); } catch { throw new Error('That is not a valid address. Example: https://cloud.example.org'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The Nextcloud must be reachable via https://.');
  if (u.username || u.password) throw new Error('Please do not put credentials into the address.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

// Folder path: single names, no jumps upwards
function cleanFolder(v) {
  const parts = String(v || '').split('/').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p) || p.length > 200) throw new Error('Invalid folder name.');
  }
  if (parts.length > 12) throw new Error('The folder path is too deep.');
  return parts.join('/');
}

function save(patch) {
  const cur = raw();
  const b = patch || {};
  const next = { ...cur };
  if (b.enabled !== undefined) next.enabled = !!b.enabled;
  if (b.mode !== undefined) next.mode = b.mode === 'share' ? 'share' : 'user';
  if (b.dayFolders !== undefined) next.dayFolders = !!b.dayFolders;
  if (b.url !== undefined) next.url = cleanUrl(b.url).replace(/\/index\.php$/, '');
  if (b.user !== undefined) next.user = String(b.user).trim().slice(0, 120);
  if (b.folder !== undefined) next.folder = cleanFolder(b.folder);
  if (b.shareUrl !== undefined) next.shareUrl = cleanUrl(b.shareUrl);
  // Empty password field = unchanged. Removing works explicitly via clearPass / clearSharePass.
  if (typeof b.pass === 'string' && b.pass) next.pass = seal(b.pass.slice(0, 300));
  if (typeof b.sharePass === 'string' && b.sharePass) next.sharePass = seal(b.sharePass.slice(0, 300));
  if (b.clearPass) next.pass = '';
  if (b.clearSharePass) next.sharePass = '';
  // Different address or user: the remembered user id no longer applies
  if (next.url !== cur.url || next.user !== cur.user) next.userId = '';
  if (next.shareUrl !== cur.shareUrl) next.shareDav = '';
  settings.setInternal('nextcloud', next);
  madeDirs.clear();
  return view();
}

// ---------- WebDAV ----------
const enc = (p) => String(p).split('/').filter(Boolean).map(encodeURIComponent).join('/');
const basic = (user, pass) => 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');

// Split a share link https://cloud/s/TOKEN or https://cloud/index.php/s/TOKEN
function parseShare(shareUrl) {
  const u = new URL(shareUrl);
  const m = /^(.*?)(?:\/index\.php)?\/s\/([A-Za-z0-9]{4,64})$/.exec(u.pathname);
  if (!m) throw new Error('That does not look like a share link. It ends in /s/ and a code.');
  return { base: u.origin + m[1], token: m[2] };
}

// Where to upload and with which credentials?
function target(c = raw()) {
  const s = secrets(c);
  if (c.mode === 'share') {
    if (!c.shareUrl) throw new Error('Please enter the share link.');
    const { base, token } = parseShare(c.shareUrl);
    // Newer Nextcloud: /public.php/dav/files/TOKEN, older: /public.php/webdav with the token as user ('neu' = new, 'alt' = old; stored values)
    const roots = { neu: `${base}/public.php/dav/files/${token}`, alt: `${base}/public.php/webdav` };
    return { mode: 'share', roots, root: roots[c.shareDav] || roots.neu, auth: basic(token, s.sharePass), token, base };
  }
  if (!c.url || !c.user) throw new Error('Please enter address and user.');
  if (!s.pass) throw new Error('Please enter the app password.');
  return { mode: 'user', base: c.url, root: `${c.url}/remote.php/dav/files/${encodeURIComponent(c.userId || c.user)}`, auth: basic(c.user, s.pass) };
}

async function dav(method, url, auth, { headers = {}, body, timeout = TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: auth, 'User-Agent': 'Photobox', 'X-Requested-With': 'XMLHttpRequest', ...headers },
      ...(body && typeof body.pipe === 'function' ? { duplex: 'half' } : {}),
    });
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error('The Nextcloud does not answer (timeout).');
    throw new Error('The Nextcloud is not reachable. Check the address and the internet connection.');
  }
  return res;
}

function explain(status) {
  if (status === 401) return 'Sign-in refused. Check user and app password.';
  if (status === 403) return 'No write permission for this folder.';
  if (status === 404) return 'Folder not found.';
  if (status === 423) return 'The file is locked in the Nextcloud right now.';
  if (status === 507) return 'The Nextcloud storage is full.';
  if (status >= 300 && status < 400) return 'The Nextcloud redirects. Please enter the exact address (with https and nothing appended).';
  if (status === 429) return 'The Nextcloud is throttling because of too many requests. Try again later.';
  return `The Nextcloud reports an error (${status}).`;
}

// Read a PROPFIND response. Nextcloud writes the elements with a prefix (d:, oc:), other servers without.
const PROPFIND = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/><oc:permissions/></d:prop></d:propfind>';
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function parseMultistatus(xml) {
  const out = [];
  const text = String(xml).slice(0, 2_000_000);
  for (const part of text.split(/<(?:[A-Za-z0-9]+:)?response[\s>]/).slice(1)) {
    const href = /<(?:[A-Za-z0-9]+:)?href>([^<]*)</.exec(part);
    if (!href) continue;
    let p;
    try { p = decodeURIComponent(unxml(href[1]).replace(/^https?:\/\/[^/]+/i, '')); } catch { continue; }
    const perm = /<(?:[A-Za-z0-9]+:)?permissions>([^<]*)</.exec(part);
    out.push({ path: p, dir: /<(?:[A-Za-z0-9]+:)?collection\s*\/?>/.test(part), permissions: perm ? perm[1] : '' });
  }
  return out;
}

// ---------- Test the credentials ----------
async function test() {
  const c = raw();
  const t = target(c);
  if (t.mode === 'share') {
    // Try both addresses. Upload-only shares forbid listing: that still counts as reachable.
    let last = 0;
    for (const kind of ['neu', 'alt']) {
      const r = await dav('PROPFIND', t.roots[kind] + '/', t.auth, { headers: { Depth: '0', 'Content-Type': 'application/xml' }, body: PROPFIND });
      last = r.status;
      if (r.status === 207 || r.status === 403 || r.status === 405) {
        settings.setInternal('nextcloud', { ...c, shareDav: kind });
        return { ok: true, mode: 'share', text: r.status === 207 ? 'Share link reachable.' : 'Share link reachable (upload-only share).' };
      }
      if (r.status === 401) throw new Error('The share link requires a password, or the password is wrong.');
    }
    throw new Error(last === 404 ? 'Share link not found. Is the share still active?' : explain(last));
  }
  // User: first check the credentials and fetch the internal id (it can differ from the login name)
  const r = await dav('GET', `${t.base}/ocs/v2.php/cloud/user?format=json`, t.auth, { headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' } });
  if (r.status === 401) throw new Error(explain(401));
  let userId = c.user;
  let name = c.user;
  if (r.ok) {
    try { const j = await r.json(); const d = j && j.ocs && j.ocs.data; if (d && typeof d.id === 'string' && d.id) { userId = d.id; name = d['display-name'] || d.displayname || d.id; } } catch { /* fall back to the login name */ }
  } else if (r.status !== 404) {
    throw new Error(explain(r.status));
  }
  const root = `${t.base}/remote.php/dav/files/${encodeURIComponent(userId)}/`;
  const p = await dav('PROPFIND', root, t.auth, { headers: { Depth: '0', 'Content-Type': 'application/xml' }, body: PROPFIND });
  if (p.status !== 207) throw new Error(p.status === 404 ? 'No Nextcloud answers at this address.' : explain(p.status));
  settings.setInternal('nextcloud', { ...c, userId });
  return { ok: true, mode: 'user', text: `Sign-in works. Signed in as ${String(name).slice(0, 80)}.` };
}

// ---------- Browse folders (user mode only) ----------
async function folders(pathIn) {
  const c = raw();
  const t = target(c);
  if (t.mode !== 'user') throw new Error('Folders can only be browsed with a user.');
  const rel = cleanFolder(pathIn);
  const url = `${t.root}/${rel ? enc(rel) + '/' : ''}`;
  const r = await dav('PROPFIND', url, t.auth, { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: PROPFIND });
  if (r.status !== 207) throw new Error(explain(r.status));
  const base = decodeURIComponent(new URL(url).pathname).replace(/\/+$/, '');
  const items = [];
  for (const e of parseMultistatus(await r.text())) {
    const p = e.path.replace(/\/+$/, '');
    if (!e.dir || p === base || !p.startsWith(base + '/')) continue;
    const name = p.slice(base.length + 1);
    if (!name || name.includes('/')) continue;
    // Permissions according to Nextcloud: C = create files, K = create folders, S = shared with me
    items.push({ name, path: rel ? `${rel}/${name}` : name, writable: !e.permissions || e.permissions.includes('C'), shared: e.permissions.includes('S') });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { path: rel, parent: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : rel ? '' : null, folders: items.slice(0, 500) };
}

// ---------- Upload ----------
const madeDirs = new Set();
async function ensureDir(t, rel) {
  let cur = '';
  for (const part of rel.split('/').filter(Boolean)) {
    cur = cur ? `${cur}/${part}` : part;
    if (madeDirs.has(cur)) continue;
    const r = await dav('MKCOL', `${t.root}/${enc(cur)}`, t.auth);
    // 405 = exists already
    if (r.status !== 201 && r.status !== 405) throw new Error(r.status === 403 ? 'No permission to create a subfolder in the target folder.' : explain(r.status));
    madeDirs.add(cur);
  }
}

const safeName = (s) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// Target path of a photo: with a user "<folder>/<date party>/file.jpg", with a share link everything in the file name
function remotePath(c, photo, party) {
  const day = partydate.autoIso(photo.created_at, settings.get('dateRollHour'));
  const pname = safeName(party && party.name) || 'Photobox';
  const file = `photobox-${String(photo.no).padStart(4, '0')}-${photo.id.slice(0, 8)}.jpg`;
  if (c.mode === 'share') return { dir: '', file: `${day}_${pname.replace(/ /g, '-')}_${file}` };
  const dir = [c.folder, c.dayFolders !== false ? `${day} ${pname}` : ''].filter(Boolean).join('/');
  return { dir, file: c.dayFolders !== false ? file : `${day}_${file}` };
}

async function uploadOne(c, t, photo, party) {
  const src = filePath(photo.id, 'orig');
  if (!fs.existsSync(src)) throw Object.assign(new Error('The file is missing on the Photobox.'), { permanent: true });
  const { dir, file } = remotePath(c, photo, party);
  if (dir) await ensureDir(t, dir);
  const body = await fs.promises.readFile(src);
  const url = `${t.root}/${dir ? enc(dir) + '/' : ''}${encodeURIComponent(file)}`;
  const r = await dav('PUT', url, t.auth, { headers: { 'Content-Type': 'image/jpeg', 'X-OC-Mtime': String(Math.floor(photo.created_at / 1000)) }, body, timeout: UPLOAD_TIMEOUT_MS });
  if (r.status === 404 || r.status === 409) { madeDirs.clear(); throw new Error('The target folder is missing in the Nextcloud.'); }
  if (![200, 201, 204].includes(r.status)) throw new Error(explain(r.status));
  return dir ? `${dir}/${file}` : file;
}

function enqueue(photoId) {
  if (!raw().enabled) return;
  db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) VALUES (?, 'wartet', 0, 0, ?)").run(photoId, now());
  setImmediate(tick);
}

// Queue all photos that were not uploaded yet (e.g. after setting up)
function backfill() {
  const r = db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) SELECT id, 'wartet', 0, 0, ? FROM photos WHERE deleted = 0").run(now());
  setImmediate(tick);
  return r.changes;
}

// Retry failed uploads
function retry() {
  const r = db.prepare("UPDATE cloud_uploads SET status = 'wartet', tries = 0, next_try = 0 WHERE status IN ('fehler', 'wartet')").run();
  setImmediate(tick);
  return r.changes;
}

let busy = false;
let lastProblem = '';
async function tick() {
  if (busy) return;
  const c = raw();
  if (!c.enabled) return;
  busy = true;
  try {
    const rows = db.prepare("SELECT * FROM cloud_uploads WHERE status = 'wartet' AND next_try <= ? ORDER BY created_at LIMIT 5").all(now());
    if (!rows.length) return;
    let t;
    try { t = target(c); } catch (e) { noteProblem(e.message); return; }
    for (const row of rows) {
      const photo = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(row.photo_id);
      if (!photo) { db.prepare('DELETE FROM cloud_uploads WHERE photo_id = ?').run(row.photo_id); continue; }
      const party = photo.party_id ? db.prepare('SELECT * FROM parties WHERE id = ?').get(photo.party_id) : null;
      try {
        const remote = await uploadOne(c, t, photo, party);
        db.prepare("UPDATE cloud_uploads SET status = 'fertig', done_at = ?, remote_path = ?, error = NULL WHERE photo_id = ?").run(now(), remote, row.photo_id);
        if (lastProblem) { logEvent({ actor: 'System', action: 'nextcloud', detail: 'Uploading to the Nextcloud works again' }); lastProblem = ''; }
      } catch (e) {
        const tries = row.tries + 1;
        const give = e.permanent || tries >= MAX_TRIES;
        db.prepare('UPDATE cloud_uploads SET tries = ?, next_try = ?, error = ?, status = ? WHERE photo_id = ?')
          .run(tries, now() + Math.min(60, 2 ** tries) * 60_000, String(e.message).slice(0, 300), give ? 'fehler' : 'wartet', row.photo_id);
        noteProblem(e.message);
        // After an error, do not try all further photos right away
        break;
      }
    }
  } catch (e) {
    console.error('Nextcloud queue:', e.message);
  } finally {
    busy = false;
  }
  if (db.prepare("SELECT 1 FROM cloud_uploads WHERE status = 'wartet' AND next_try <= ? LIMIT 1").get(now())) setImmediate(tick);
}

// The same error is logged only once until uploads work again
function noteProblem(message) {
  const m = String(message).slice(0, 200);
  if (m === lastProblem) return;
  lastProblem = m;
  logEvent({ actor: 'System', action: 'nextcloud', detail: `Uploading to the Nextcloud fails: ${m}` });
}

function status() {
  const c = db.prepare("SELECT SUM(status='wartet') AS wartet, SUM(status='fertig') AS fertig, SUM(status='fehler') AS fehler, MAX(done_at) AS last FROM cloud_uploads").get();
  const err = db.prepare("SELECT error FROM cloud_uploads WHERE error IS NOT NULL AND status IN ('wartet','fehler') ORDER BY next_try DESC LIMIT 1").get();
  const total = db.prepare('SELECT COUNT(*) AS c FROM photos WHERE deleted = 0').get().c;
  return { enabled: !!raw().enabled, waiting: c.wartet || 0, done: c.fertig || 0, failed: c.fehler || 0, lastDone: c.last || null, lastError: err ? err.error : '', photos: total };
}

features.register({
  id: 'cloud',
  on: () => !!raw().enabled,
  ready: () => { const c = raw(); return c.mode === 'share' ? !!c.shareUrl : !!(c.url && c.user && secrets(c).pass); },
  provider: () => 'nextcloud',
  set: (v) => save({ enabled: v }),
});

const timer = setInterval(tick, 30_000);
timer.unref();

module.exports = { view, save, test, folders, enqueue, backfill, retry, tick, status, parseMultistatus, parseShare, cleanUrl, cleanFolder, remotePath, seal, open, raw };
