'use strict';
// Fotos ohne Banner (Originale ohne Metadaten) in eine Nextcloud sichern.
// Zwei Wege: ein Benutzer mit App-Passwort (WebDAV) oder ein Freigabelink mit Upload-Recht.
// Hochgeladen wird im Hintergrund mit Warteschlange, die Party läuft auch ohne Internet weiter.
// Das Passwort liegt verschlüsselt in der Datenbank oder kommt aus FOTOBOX_NEXTCLOUD_PASS. Es wird nie zurückgegeben.

const crypto = require('crypto');
const fs = require('fs');
const cfg = require('./config');
const settings = require('./settings');
const partydate = require('./partydate');
const { db, now, logEvent } = require('./db');
const { filePath } = require('./images');

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const MAX_TRIES = 12;
const DEFAULTS = { enabled: false, mode: 'user', url: '', user: '', userId: '', folder: '', dayFolders: true, shareUrl: '', shareDav: '', pass: '', sharePass: '' };

// ---------- Passwort verschlüsselt ablegen (AES-256-GCM, Schlüssel aus dem Geheimnis der Installation) ----------
const key = () => crypto.createHash('sha256').update('fotobox-nextcloud|' + cfg.secret).digest();
function seal(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}
function open(sealed) {
  try {
    const [v, iv, tag, body] = String(sealed || '').split('.');
    if (v !== 'v1') return '';
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// ---------- Einstellungen ----------
function raw() {
  return { ...DEFAULTS, ...(settings.get('nextcloud') || {}) };
}
const envPass = () => process.env.FOTOBOX_NEXTCLOUD_PASS || '';
function secrets(c = raw()) {
  return { pass: envPass() || open(c.pass), sharePass: open(c.sharePass) };
}

// Für die Web-UI: ohne Passwörter
function view() {
  const c = raw();
  return {
    enabled: !!c.enabled, mode: c.mode === 'share' ? 'share' : 'user', url: c.url, user: c.user, folder: c.folder, dayFolders: c.dayFolders !== false,
    shareUrl: c.shareUrl, passSet: !!(envPass() || c.pass), passFromEnv: !!envPass(), sharePassSet: !!c.sharePass,
  };
}

// Adresse prüfen: nur https (http nur für Tests gegen den eigenen Rechner), keine Zugangsdaten in der Adresse
function cleanUrl(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  let u;
  try { u = new URL(t); } catch { throw new Error('Das ist keine gültige Adresse. Beispiel: https://cloud.example.org'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Die Nextcloud muss über https:// erreichbar sein.');
  if (u.username || u.password) throw new Error('Bitte keine Zugangsdaten in die Adresse schreiben.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

// Ordnerpfad: einzelne Namen, keine Sprünge nach oben
function cleanFolder(v) {
  const parts = String(v || '').split('/').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p) || p.length > 200) throw new Error('Ungültiger Ordnername.');
  }
  if (parts.length > 12) throw new Error('Der Ordnerpfad ist zu tief.');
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
  // Leeres Passwortfeld = unverändert. Entfernen geht ausdrücklich über clearPass / clearSharePass.
  if (typeof b.pass === 'string' && b.pass) next.pass = seal(b.pass.slice(0, 300));
  if (typeof b.sharePass === 'string' && b.sharePass) next.sharePass = seal(b.sharePass.slice(0, 300));
  if (b.clearPass) next.pass = '';
  if (b.clearSharePass) next.sharePass = '';
  // Andere Adresse oder anderer Benutzer: gemerkte Kennung gilt nicht mehr
  if (next.url !== cur.url || next.user !== cur.user) next.userId = '';
  if (next.shareUrl !== cur.shareUrl) next.shareDav = '';
  settings.setInternal('nextcloud', next);
  madeDirs.clear();
  return view();
}

// ---------- WebDAV ----------
const enc = (p) => String(p).split('/').filter(Boolean).map(encodeURIComponent).join('/');
const basic = (user, pass) => 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');

// Freigabelink https://cloud/s/TOKEN oder https://cloud/index.php/s/TOKEN zerlegen
function parseShare(shareUrl) {
  const u = new URL(shareUrl);
  const m = /^(.*?)(?:\/index\.php)?\/s\/([A-Za-z0-9]{4,64})$/.exec(u.pathname);
  if (!m) throw new Error('Das sieht nicht nach einem Freigabelink aus. Er endet auf /s/ und einen Code.');
  return { base: u.origin + m[1], token: m[2] };
}

// Wohin wird hochgeladen und mit welcher Anmeldung?
function target(c = raw()) {
  const s = secrets(c);
  if (c.mode === 'share') {
    if (!c.shareUrl) throw new Error('Bitte den Freigabelink eintragen.');
    const { base, token } = parseShare(c.shareUrl);
    // Neuere Nextcloud: /public.php/dav/files/TOKEN, ältere: /public.php/webdav mit dem Code als Benutzer
    const roots = { neu: `${base}/public.php/dav/files/${token}`, alt: `${base}/public.php/webdav` };
    return { mode: 'share', roots, root: roots[c.shareDav] || roots.neu, auth: basic(token, s.sharePass), token, base };
  }
  if (!c.url || !c.user) throw new Error('Bitte Adresse und Benutzer eintragen.');
  if (!s.pass) throw new Error('Bitte das App-Passwort eintragen.');
  return { mode: 'user', base: c.url, root: `${c.url}/remote.php/dav/files/${encodeURIComponent(c.userId || c.user)}`, auth: basic(c.user, s.pass) };
}

async function dav(method, url, auth, { headers = {}, body, timeout = TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: auth, 'User-Agent': 'Fotobox', 'X-Requested-With': 'XMLHttpRequest', ...headers },
      ...(body && typeof body.pipe === 'function' ? { duplex: 'half' } : {}),
    });
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error('Die Nextcloud antwortet nicht (Zeitüberschreitung).');
    throw new Error('Die Nextcloud ist nicht erreichbar. Adresse und Internetverbindung prüfen.');
  }
  return res;
}

function explain(status) {
  if (status === 401) return 'Anmeldung abgelehnt. Benutzer und App-Passwort prüfen.';
  if (status === 403) return 'Kein Schreibrecht für diesen Ordner.';
  if (status === 404) return 'Ordner nicht gefunden.';
  if (status === 423) return 'Die Datei ist in der Nextcloud gerade gesperrt.';
  if (status === 507) return 'Der Speicher der Nextcloud ist voll.';
  if (status >= 300 && status < 400) return 'Die Nextcloud leitet um. Bitte die genaue Adresse eintragen (mit https und ohne Zusatz).';
  if (status === 429) return 'Die Nextcloud bremst wegen zu vieler Anfragen. Später erneut.';
  return `Die Nextcloud meldet einen Fehler (${status}).`;
}

// Antwort auf PROPFIND lesen. Die Nextcloud schreibt die Elemente mit Präfix (d:, oc:), andere Server ohne.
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

// ---------- Anmeldung testen ----------
async function test() {
  const c = raw();
  const t = target(c);
  if (t.mode === 'share') {
    // Beide Adressen probieren. Reine Upload-Freigaben verbieten das Auflisten: das zählt trotzdem als erreichbar.
    let last = 0;
    for (const kind of ['neu', 'alt']) {
      const r = await dav('PROPFIND', t.roots[kind] + '/', t.auth, { headers: { Depth: '0', 'Content-Type': 'application/xml' }, body: PROPFIND });
      last = r.status;
      if (r.status === 207 || r.status === 403 || r.status === 405) {
        settings.setInternal('nextcloud', { ...c, shareDav: kind });
        return { ok: true, mode: 'share', text: r.status === 207 ? 'Freigabelink erreichbar.' : 'Freigabelink erreichbar (reine Upload-Freigabe).' };
      }
      if (r.status === 401) throw new Error('Der Freigabelink verlangt ein Passwort, oder das Passwort stimmt nicht.');
    }
    throw new Error(last === 404 ? 'Freigabelink nicht gefunden. Ist die Freigabe noch aktiv?' : explain(last));
  }
  // Benutzer: erst die Anmeldung prüfen und die interne Kennung holen (sie kann vom Anmeldenamen abweichen)
  const r = await dav('GET', `${t.base}/ocs/v2.php/cloud/user?format=json`, t.auth, { headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' } });
  if (r.status === 401) throw new Error(explain(401));
  let userId = c.user;
  let name = c.user;
  if (r.ok) {
    try { const j = await r.json(); const d = j && j.ocs && j.ocs.data; if (d && typeof d.id === 'string' && d.id) { userId = d.id; name = d['display-name'] || d.displayname || d.id; } } catch { /* dann eben der Anmeldename */ }
  } else if (r.status !== 404) {
    throw new Error(explain(r.status));
  }
  const root = `${t.base}/remote.php/dav/files/${encodeURIComponent(userId)}/`;
  const p = await dav('PROPFIND', root, t.auth, { headers: { Depth: '0', 'Content-Type': 'application/xml' }, body: PROPFIND });
  if (p.status !== 207) throw new Error(p.status === 404 ? 'Unter dieser Adresse antwortet keine Nextcloud.' : explain(p.status));
  settings.setInternal('nextcloud', { ...c, userId });
  return { ok: true, mode: 'user', text: `Anmeldung klappt. Angemeldet als ${String(name).slice(0, 80)}.` };
}

// ---------- Ordner durchsuchen (nur mit Benutzer) ----------
async function folders(pathIn) {
  const c = raw();
  const t = target(c);
  if (t.mode !== 'user') throw new Error('Ordner lassen sich nur mit einem Benutzer durchsuchen.');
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
    // Rechte laut Nextcloud: C = Dateien anlegen, K = Ordner anlegen, S = mit mir geteilt
    items.push({ name, path: rel ? `${rel}/${name}` : name, writable: !e.permissions || e.permissions.includes('C'), shared: e.permissions.includes('S') });
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return { path: rel, parent: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : rel ? '' : null, folders: items.slice(0, 500) };
}

// ---------- Hochladen ----------
const madeDirs = new Set();
async function ensureDir(t, rel) {
  let cur = '';
  for (const part of rel.split('/').filter(Boolean)) {
    cur = cur ? `${cur}/${part}` : part;
    if (madeDirs.has(cur)) continue;
    const r = await dav('MKCOL', `${t.root}/${enc(cur)}`, t.auth);
    // 405 = gibt es schon
    if (r.status !== 201 && r.status !== 405) throw new Error(r.status === 403 ? 'Kein Recht, im Zielordner einen Unterordner anzulegen.' : explain(r.status));
    madeDirs.add(cur);
  }
}

const safeName = (s) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// Zielpfad eines Fotos: mit Benutzer "<Ordner>/<Datum Party>/datei.jpg", beim Freigabelink alles im Dateinamen
function remotePath(c, photo, party) {
  const day = partydate.autoIso(photo.created_at, settings.get('dateRollHour'));
  const pname = safeName(party && party.name) || 'Fotobox';
  const file = `fotobox-${String(photo.no).padStart(4, '0')}-${photo.id.slice(0, 8)}.jpg`;
  if (c.mode === 'share') return { dir: '', file: `${day}_${pname.replace(/ /g, '-')}_${file}` };
  const dir = [c.folder, c.dayFolders !== false ? `${day} ${pname}` : ''].filter(Boolean).join('/');
  return { dir, file: c.dayFolders !== false ? file : `${day}_${file}` };
}

async function uploadOne(c, t, photo, party) {
  const src = filePath(photo.id, 'orig');
  if (!fs.existsSync(src)) throw Object.assign(new Error('Die Datei fehlt auf der Fotobox.'), { permanent: true });
  const { dir, file } = remotePath(c, photo, party);
  if (dir) await ensureDir(t, dir);
  const body = await fs.promises.readFile(src);
  const url = `${t.root}/${dir ? enc(dir) + '/' : ''}${encodeURIComponent(file)}`;
  const r = await dav('PUT', url, t.auth, { headers: { 'Content-Type': 'image/jpeg', 'X-OC-Mtime': String(Math.floor(photo.created_at / 1000)) }, body, timeout: UPLOAD_TIMEOUT_MS });
  if (r.status === 404 || r.status === 409) { madeDirs.clear(); throw new Error('Der Zielordner fehlt in der Nextcloud.'); }
  if (![200, 201, 204].includes(r.status)) throw new Error(explain(r.status));
  return dir ? `${dir}/${file}` : file;
}

function enqueue(photoId) {
  if (!raw().enabled) return;
  db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) VALUES (?, 'wartet', 0, 0, ?)").run(photoId, now());
  setImmediate(tick);
}

// Alle Fotos einreihen, die noch nicht hochgeladen wurden (z. B. nach dem Einrichten)
function backfill() {
  const r = db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) SELECT id, 'wartet', 0, 0, ? FROM photos WHERE deleted = 0").run(now());
  setImmediate(tick);
  return r.changes;
}

// Fehlgeschlagene erneut versuchen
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
        if (lastProblem) { logEvent({ actor: 'System', action: 'nextcloud', detail: 'Hochladen in die Nextcloud klappt wieder' }); lastProblem = ''; }
      } catch (e) {
        const tries = row.tries + 1;
        const give = e.permanent || tries >= MAX_TRIES;
        db.prepare('UPDATE cloud_uploads SET tries = ?, next_try = ?, error = ?, status = ? WHERE photo_id = ?')
          .run(tries, now() + Math.min(60, 2 ** tries) * 60_000, String(e.message).slice(0, 300), give ? 'fehler' : 'wartet', row.photo_id);
        noteProblem(e.message);
        // Bei einem Fehler nicht gleich alle weiteren Fotos durchprobieren
        break;
      }
    }
  } catch (e) {
    console.error('Nextcloud-Warteschlange:', e.message);
  } finally {
    busy = false;
  }
  if (db.prepare("SELECT 1 FROM cloud_uploads WHERE status = 'wartet' AND next_try <= ? LIMIT 1").get(now())) setImmediate(tick);
}

// Derselbe Fehler steht nur einmal im Protokoll, bis es wieder klappt
function noteProblem(message) {
  const m = String(message).slice(0, 200);
  if (m === lastProblem) return;
  lastProblem = m;
  logEvent({ actor: 'System', action: 'nextcloud', detail: `Hochladen in die Nextcloud klappt nicht: ${m}` });
}

function status() {
  const c = db.prepare("SELECT SUM(status='wartet') AS wartet, SUM(status='fertig') AS fertig, SUM(status='fehler') AS fehler, MAX(done_at) AS last FROM cloud_uploads").get();
  const err = db.prepare("SELECT error FROM cloud_uploads WHERE error IS NOT NULL AND status IN ('wartet','fehler') ORDER BY next_try DESC LIMIT 1").get();
  const total = db.prepare('SELECT COUNT(*) AS c FROM photos WHERE deleted = 0').get().c;
  return { enabled: !!raw().enabled, waiting: c.wartet || 0, done: c.fertig || 0, failed: c.fehler || 0, lastDone: c.last || null, lastError: err ? err.error : '', photos: total };
}

const timer = setInterval(tick, 30_000);
timer.unref();

module.exports = { view, save, test, folders, enqueue, backfill, retry, tick, status, parseMultistatus, parseShare, cleanUrl, cleanFolder, remotePath, seal, open, raw };
