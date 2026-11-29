'use strict';
// Angriffstests gegen den echten, laufenden Server (eigener Prozess, eigenes Datenverzeichnis, Testmodus ohne Druck und Mail).
// Jeder Test versucht etwas, das nicht gehen darf. Anfragen "von außen" tragen eine öffentliche Adresse in X-Forwarded-For,
// so wie sie der Nginx Proxy Manager weiterreicht. Anfragen ohne diesen Header kommen aus dem Heimnetz.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const sharp = require('sharp');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-angriff-'));
// Zufälliges Notfall-Passwort nur für diesen Lauf
const emergencyWord = crypto.randomBytes(12).toString('base64url');
const salt = crypto.randomBytes(16);
const emergencyHash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(emergencyWord, salt, 32).toString('hex')}`;

let base;
let child;
let db;
let partyCode;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const outside = (n) => `203.0.113.${n}`;

async function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['src/server.js', '--dry-run'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, FOTOBOX_PORT: String(port), FOTOBOX_HOST: '127.0.0.1', FOTOBOX_DATA_DIR: dataDir, FOTOBOX_PUBLIC_URL: base, FOTOBOX_EMERGENCY_HASH: emergencyHash, FOTOBOX_OIDC_ENABLED: '0', FOTOBOX_CONFIG: path.join(dataDir, 'keine-config.json') },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/v1/health')).ok) break; } catch { /* startet noch */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  db = new Database(path.join(dataDir, 'fotobox.db'));
  partyCode = db.prepare('SELECT code FROM parties WHERE active = 1').get().code;
});
test.after(() => { try { db.close(); } catch { /* egal */ } child.kill(); });

// Anmeldung wie nach dem Entra-Login: Zeile in sessions plus Cookie
function login(role, user = `${role}@example.org`) {
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id_hash,user,name,role,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(sha(sid), user, role, role, Date.now(), Date.now() + 3600_000);
  return `fb_session=${sid}`;
}
async function call(method, url, { cookie, token, body, from, headers = {}, raw, type } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (token) h.Authorization = `Device ${token}`;
  if (from) h['X-Forwarded-For'] = from;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; }
  if (raw) h['Content-Type'] = type;
  const send = method === 'GET' ? undefined : raw || (body !== undefined ? JSON.stringify(body) : undefined);
  const r = await fetch(base + url, { method, headers: h, body: send, redirect: 'manual' });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: r.status, text, body: json, headers: r.headers };
}
const admin = (method, url, opt = {}) => call(method, url, { headers: { 'X-Fotobox': '1' }, ...opt });
async function guest(from) {
  const r = await call('POST', '/api/v1/devices/join', { body: { code: partyCode }, from });
  assert.strictEqual(r.status, 200);
  return r.body.token;
}
const jpeg = (w = 800, h = 600, extra) => { let i = sharp({ create: { width: w, height: h, channels: 3, background: '#3366aa' } }); if (extra) i = extra(i); return i.jpeg().toBuffer(); };
async function upload(token, buf, from, type = 'image/jpeg') {
  return call('POST', '/api/v1/photos', { token, raw: buf, type, from });
}

// ---------- Verwaltung ----------
const ADMIN_GET = ['/me', '/stats', '/parties', '/photos', '/photos/abc', '/photos-export.zip', '/log', '/log.csv', '/devices', '/printers', '/printers/discover', '/print-jobs', '/nextcloud', '/nextcloud/folders', '/settings', '/parties/x/poster'];
const ADMIN_WRITE = [['POST', '/parties'], ['PATCH', '/parties/x'], ['POST', '/parties/x/rotate-code'], ['PUT', '/fixed-code'], ['POST', '/fixed-code/rotate'], ['PATCH', '/photos/x/layout'],
  ['POST', '/photos/x/reprint'], ['POST', '/photos/x/mail'], ['DELETE', '/photos/x'], ['PATCH', '/devices/x'], ['POST', '/pairing-codes'], ['POST', '/printers'], ['DELETE', '/printers/x'],
  ['POST', '/printers/ipp'], ['PUT', '/printers/ipp/x'], ['DELETE', '/printers/ipp/x'], ['POST', '/printers/ipp/x/activate'], ['POST', '/supplies/reset'], ['POST', '/printers/x/activate'],
  ['POST', '/printers/x/enable'], ['POST', '/printers/test'], ['POST', '/printing/pause'], ['POST', '/print-jobs/x/approve'], ['POST', '/print-jobs/x/cancel'], ['PUT', '/nextcloud'],
  ['POST', '/nextcloud/test'], ['POST', '/nextcloud/retry'], ['POST', '/nextcloud/backfill'], ['PUT', '/settings'], ['POST', '/mail/test']];
// Was Helfer dürfen: Übersicht, Fotos ansehen, Nachdruck, Warteschlange
const HELPER_OK = new Set(['GET /me', 'GET /stats', 'GET /photos', 'GET /photos/abc', 'GET /print-jobs', 'POST /photos/x/reprint']);

test('Verwaltung: ohne Anmeldung ist jede Adresse zu, auch mit Gäste-Gerät und erfundenem Cookie', async () => {
  const token = await guest(outside(1));
  for (const opt of [{}, { token }, { cookie: 'fb_session=' + crypto.randomBytes(24).toString('base64url') }, { cookie: 'fb_session=' }]) {
    for (const u of ADMIN_GET) assert.strictEqual((await admin('GET', '/api/v1/admin' + u, opt)).status, 401, `GET ${u}`);
    for (const [m, u] of ADMIN_WRITE) assert.strictEqual((await admin(m, '/api/v1/admin' + u, { ...opt, body: {} })).status, 401, `${m} ${u}`);
  }
});

test('Verwaltung: Helfer kommen an nichts, was nur der Admin darf, und sehen keine IP-Adressen', async () => {
  const cookie = login('helfer');
  for (const u of ADMIN_GET) if (!HELPER_OK.has('GET ' + u)) assert.strictEqual((await admin('GET', '/api/v1/admin' + u, { cookie })).status, 403, `GET ${u}`);
  for (const [m, u] of ADMIN_WRITE) if (!HELPER_OK.has(`${m} ${u}`)) assert.strictEqual((await admin(m, '/api/v1/admin' + u, { cookie, body: {} })).status, 403, `${m} ${u}`);
  const token = await guest(outside(2));
  const up = await upload(token, await jpeg(), outside(2));
  assert.strictEqual(up.status, 200);
  const stats = await admin('GET', '/api/v1/admin/stats', { cookie });
  assert.ok(stats.body.activity.length && stats.body.activity.every((e) => e.ip === null));
  const detail = await admin('GET', `/api/v1/admin/photos/${up.body.id}`, { cookie });
  assert.deepStrictEqual([detail.status, detail.body.ip, detail.body.userAgent], [200, null, null]);
  assert.strictEqual((await admin('GET', `/api/v1/admin/photos/${up.body.id}`, { cookie: login('admin') })).body.ip, outside(2));
});

test('Verwaltung: abgelaufene und abgemeldete Sitzungen gelten nicht mehr', async () => {
  const cookie = login('admin');
  db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(Date.now() - 1000, sha(cookie.split('=')[1]));
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie })).status, 401);
  const c2 = login('admin');
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie: c2 })).status, 200);
  await call('POST', '/api/v1/auth/logout', { cookie: c2, body: {} });
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie: c2 })).status, 401);
});

test('CSRF und CORS: fremde Seiten können nichts auslösen und nichts lesen', async () => {
  const cookie = login('admin');
  // Ohne den eigenen Header (den eine fremde Seite nicht setzen kann) wird nichts geändert
  for (const [m, u] of ADMIN_WRITE) assert.strictEqual((await call(m, '/api/v1/admin' + u, { cookie, body: {} })).status, 403, `${m} ${u}`);
  // Formular einer fremden Seite: kein JSON, kein Header
  assert.strictEqual((await call('POST', '/api/v1/admin/parties', { cookie, raw: 'name=boese', type: 'application/x-www-form-urlencoded' })).status, 403);
  // Fremder Ursprung bekommt keine CORS-Freigabe, auch nicht in der Voranfrage
  for (const m of ['GET', 'OPTIONS']) {
    const r = await call(m, '/api/v1/admin/settings', { cookie, headers: { Origin: 'https://boese.example', 'Access-Control-Request-Method': 'PUT', 'X-Fotobox': '1' } });
    assert.strictEqual(r.headers.get('access-control-allow-origin'), null);
    assert.strictEqual(r.headers.get('access-control-allow-credentials'), null);
  }
  // Das Cookie ist für Skripte unlesbar und geht bei fremden Formularen nicht mit
  const e = await call('POST', '/api/v1/auth/emergency', { body: { password: emergencyWord } });
  assert.match(e.headers.get('set-cookie'), /HttpOnly/);
  assert.match(e.headers.get('set-cookie'), /SameSite=Lax/);
});

// ---------- Notfall-Admin ----------
test('Notfall-Admin: von außen weder Anmeldung noch Nutzung einer im Heimnetz geholten Sitzung', async () => {
  // Von außen, auch mit vorgetäuschter Heimnetz-Adresse vorn in der Kette
  for (const from of [outside(3), `192.168.1.10, ${outside(3)}`, `127.0.0.1, ${outside(3)}`]) {
    assert.strictEqual((await call('POST', '/api/v1/auth/emergency', { body: { password: emergencyWord }, from })).status, 403, from);
  }
  assert.strictEqual((await call('GET', '/api/v1/info', { from: outside(3) })).body.login.emergency, false);
  const ok = await call('POST', '/api/v1/auth/emergency', { body: { password: emergencyWord } });
  assert.strictEqual(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie })).status, 200, 'im Heimnetz gilt sie');
  // Dieselbe Sitzung von außen: zählt gar nicht
  const from = outside(4);
  assert.strictEqual((await call('GET', '/api/v1/auth/me', { cookie, from })).status, 401);
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie, from })).status, 401);
  assert.strictEqual((await call('GET', '/api/v1/info', { cookie, from })).body.user, null);
  assert.strictEqual((await call('POST', '/api/v1/devices/join', { cookie, from, body: {} })).status, 400, 'kein Beitritt ohne Code');
  assert.strictEqual((await call('POST', '/api/v1/devices/pair', { cookie, from, body: {} })).status, 400, 'keine Kopplung ohne Code');
  const token = await guest(outside(5));
  const up = await upload(token, await jpeg(), outside(5));
  assert.strictEqual((await call('GET', `/api/v1/files/${up.body.id}/orig`, { cookie, from })).status, 403, 'keine Datei ohne Signatur');
  assert.strictEqual((await call('GET', `/api/v1/photos/${up.body.id}`, { cookie, from })).status, 401);
});

test('Notfall-Admin: falsche Passwörter werden gebremst', async () => {
  const from = '192.168.77.7'; // eigenes Gerät im Heimnetz
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/api/v1/auth/emergency', { body: { password: 'falsch-' + i }, from });
  assert.strictEqual(last.status, 429);
  assert.strictEqual((await call('POST', '/api/v1/auth/emergency', { body: { password: emergencyWord }, from })).status, 429, 'auch das richtige kommt jetzt nicht mehr durch');
});

test('Entra-Rückruf: ohne gültigen Anmeldevorgang entsteht keine Sitzung', async () => {
  for (const q of ['?code=abc&state=xyz', '?code=abc', '', '?error=access_denied']) {
    const r = await call('GET', '/api/v1/auth/callback' + q, { from: outside(6), cookie: 'fb_oidc=' + Buffer.from('{"state":"xyz","nonce":"n","verifier":"v","exp":9999999999999}').toString('base64url') + '.gefaelscht' });
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /^\/#\/anmelden\?fehler=/);
    assert.doesNotMatch(r.headers.get('set-cookie') || '', /fb_session=[^;]/);
  }
});

// ---------- Gäste untereinander ----------
test('Gäste: kein Zugriff auf fremde Fotos, Aufträge und Geräte', async () => {
  const a = await guest(outside(10));
  const b = await guest(outside(11));
  const up = await upload(a, await jpeg(), outside(10));
  const id = up.body.id;
  const pr = await call('POST', `/api/v1/photos/${id}/print`, { token: a, body: { copies: 1 }, from: outside(10) });
  assert.strictEqual(pr.status, 200);
  const from = outside(11);
  assert.strictEqual((await call('GET', `/api/v1/photos/${id}`, { token: b, from })).status, 404);
  assert.strictEqual((await call('PATCH', `/api/v1/photos/${id}/layout`, { token: b, from, body: { zoom: 2 } })).status, 404);
  assert.strictEqual((await call('POST', `/api/v1/photos/${id}/print`, { token: b, from, body: {} })).status, 404);
  assert.strictEqual((await call('POST', `/api/v1/photos/${id}/mail`, { token: b, from, body: { recipients: ['x@example.org'] } })).status, 404);
  assert.strictEqual((await call('POST', `/api/v1/photos/${id}/share`, { token: b, from, body: {} })).status, 404);
  assert.strictEqual((await call('GET', `/api/v1/print-jobs/${pr.body.jobId}`, { token: b, from })).status, 404);
  // Geräte-Schlüssel: fremde Kennung mit eigenem Schlüssel, abgeschnitten, leer
  const [aid] = a.split('.');
  const [, bsecret] = b.split('.');
  for (const t of [`${aid}.${bsecret}`, `${aid}.${'A'.repeat(32)}`, aid, `${aid}.`, `${aid}.${a.split('.')[1].slice(0, -1)}x`]) {
    assert.strictEqual((await call('GET', `/api/v1/photos/${id}`, { token: t, from })).status, 401, t.slice(0, 24));
  }
  // Ohne Gerät geht nichts
  for (const [m, u] of [['POST', '/photos'], ['GET', `/photos/${id}`], ['POST', `/photos/${id}/print`], ['POST', `/photos/${id}/mail`], ['POST', `/photos/${id}/share`], ['PATCH', `/photos/${id}/layout`], ['GET', `/print-jobs/${pr.body.jobId}`], ['PUT', '/devices/me/name']]) {
    assert.strictEqual((await call(m, '/api/v1' + u, { from, body: {} })).status, 401, `${m} ${u}`);
  }
});

test('Gäste: gesperrtes Gerät und geschlossener Zugang kommen nicht mehr durch, Limits lassen sich nicht umgehen', async () => {
  const from = outside(12);
  const t = await guest(from);
  const up = await upload(t, await jpeg(), from);
  // Mehr Abzüge verlangen als erlaubt: pro Auftrag höchstens maxCopies (2), pro Handy 3
  const p1 = await call('POST', `/api/v1/photos/${up.body.id}/print`, { token: t, from, body: { copies: 9999 } });
  assert.strictEqual(p1.status, 200);
  assert.strictEqual(db.prepare('SELECT copies FROM print_jobs WHERE id = ?').get(p1.body.jobId).copies, 2);
  for (const copies of [-5, '2; DROP TABLE photos', 2]) assert.strictEqual((await call('POST', `/api/v1/photos/${up.body.id}/print`, { token: t, from, body: { copies } })).status, copies === -5 ? 200 : 429);
  assert.strictEqual(db.prepare('SELECT prints_used FROM devices WHERE id = ?').get(t.split('.')[0]).prints_used, 3);
  db.prepare('UPDATE devices SET blocked = 1 WHERE id = ?').run(t.split('.')[0]);
  assert.strictEqual((await upload(t, await jpeg(), from)).status, 403);
  db.prepare('UPDATE devices SET blocked = 0 WHERE id = ?').run(t.split('.')[0]);
  db.prepare('UPDATE parties SET guest_open = 0').run();
  try {
    assert.strictEqual((await upload(t, await jpeg(), from)).status, 403);
    assert.strictEqual((await call('POST', '/api/v1/devices/join', { body: { code: partyCode }, from })).status, 403);
  } finally { db.prepare('UPDATE parties SET guest_open = 1').run(); }
});

// ---------- Upload ----------
test('Upload: nur echte Bilder, keine Riesenbilder, keine übergroßen Dateien, Metadaten sind weg', async () => {
  const from = outside(13);
  const t = await guest(from);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  for (const [buf, type] of [[svg, 'image/png'], [svg, 'image/svg+xml'], [html, 'image/jpeg'], [html, 'text/html'], [await jpeg(), 'application/octet-stream'], [Buffer.from('GIF89a' + 'x'.repeat(50)), 'image/jpeg'], [Buffer.alloc(0), 'image/jpeg']]) {
    assert.strictEqual((await upload(t, buf, from, type)).status, 400, type);
  }
  // Bild mit 64 Megapixeln, das als Datei winzig ist (Dekompressionsbombe)
  const bomb = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(bomb.length < 1_000_000);
  assert.strictEqual((await upload(t, bomb, from, 'image/png')).status, 400);
  // Mehr als 15 MB
  assert.strictEqual((await upload(t, Buffer.alloc(16 * 1024 * 1024, 1), from)).status, 413);
  // Ort und Gerät aus den Aufnahmedaten dürfen nicht gespeichert bleiben
  const withExif = await jpeg(800, 600, (i) => i.withExif({ IFD0: { Make: 'GeheimKamera', Model: 'Spion 3000' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '52/1 31/1 0/1' } }));
  assert.ok((await sharp(withExif).metadata()).exif);
  const up = await upload(t, withExif, from);
  assert.strictEqual(up.status, 200);
  for (const v of ['orig', 'print', 'thumb']) {
    const file = fs.readFileSync(path.join(dataDir, 'photos', `${up.body.id}.${v}.jpg`));
    assert.strictEqual((await sharp(file).metadata()).exif, undefined, v);
    assert.ok(!file.includes('GeheimKamera'));
  }
  assert.ok(fs.readdirSync(path.join(dataDir, 'photos')).every((f) => /^[a-f0-9]{24}\.(orig|print|thumb|druck)\.jpg$/.test(f) || f === 'testdruck.jpg'), 'keine Reste abgelehnter Uploads');
});

// ---------- Dateien und Pfade ----------
test('Dateien: kein Ausbruch aus dem Fotoordner, Links lassen sich nicht umbauen', async () => {
  const from = outside(14);
  const t = await guest(from);
  const up = await upload(t, await jpeg(), from);
  const id = up.body.id;
  const secret = fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8');
  const cookie = login('admin');
  const tries = [`/api/v1/files/..%2f..%2fsecret.key/orig`, `/api/v1/files/${id}/..%2f..%2fsecret.key`, `/api/v1/files/${id}/orig%2f..%2f..%2fsecret.key`, `/api/v1/files/${id}%00/orig`, `/api/v1/files/${id}/orig.jpg`,
    `/api/v1/files/%2e%2e/%2e%2e`, `/api/v1/files/${id}/fotobox.db`, '/..%2fbackend/src/config.js', '/%2e%2e/%2e%2e/etc/passwd', '/..%5c..%5cbackend%5cpackage.json', '/.git/config', '/../backend/package.json',
    '/js/..%2f..%2fbackend/package.json', '/api/v1/openapi.json/../../../secret.key'];
  for (const u of tries) {
    // Als Admin: der hat für Dateien keine Signatur nötig, weiter kommt also niemand
    const r = await call('GET', u, { cookie });
    assert.ok(!r.text.includes(secret) && !r.text.includes('better-sqlite3') && !r.text.includes('root:'), u);
    assert.notStrictEqual(r.headers.get('content-type'), 'application/octet-stream', u);
  }
  // Signierter Link: gilt nur für genau diese Datei, diese Fassung und diese Zeit
  const good = new URL(base + up.body.previewUrl);
  assert.strictEqual((await call('GET', good.pathname + good.search, { from })).status, 200);
  const other = await upload(t, await jpeg(), from);
  const q = good.search;
  assert.strictEqual((await call('GET', `/api/v1/files/${id}/orig${q}`, { from })).status, 403, 'andere Fassung');
  assert.strictEqual((await call('GET', `/api/v1/files/${other.body.id}/print${q}`, { from })).status, 403, 'anderes Foto');
  assert.strictEqual((await call('GET', `/api/v1/files/${id}/print?exp=${Date.now() + 9e9}&sig=${good.searchParams.get('sig')}`, { from })).status, 403, 'verlängert');
  assert.strictEqual((await call('GET', `/api/v1/files/${id}/print?exp=${Date.now() - 1}&sig=${good.searchParams.get('sig')}`, { from })).status, 403);
  for (const s of ['', '&sig=', '&sig[]=a&sig[]=b', '&exp=NaN', '&exp=Infinity&sig=x']) assert.strictEqual((await call('GET', `/api/v1/files/${id}/print?x=1${s}`, { from })).status, 403, s);
  assert.strictEqual((await call('GET', `/api/v1/share/${id}?exp=${good.searchParams.get('exp')}&sig=${good.searchParams.get('sig')}`, { from })).status, 403, 'Datei-Signatur gilt nicht für die Download-Seite');
});

// ---------- Einschleusen ----------
test('Einschleusen: Skripte, SQL und Mail-Kopfzeilen bleiben wirkungslos', async () => {
  const from = outside(15);
  const t = await guest(from);
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const n = await call('PUT', '/api/v1/devices/me/name', { token: t, from, body: { name: evil } });
  assert.strictEqual(n.status, 200);
  assert.doesNotMatch(n.body.nick, /[<>]/);
  const cookie = login('admin');
  // Party-Name, Bannertext und Rechtstexte dürfen alles enthalten: sie gehen als JSON oder als Bild hinaus, nie als HTML
  const p = await admin('POST', '/api/v1/admin/parties', { cookie, body: { name: evil, dateLabel: '"><svg onload=alert(3)>' } });
  assert.strictEqual(p.status, 200);
  partyCode = p.body.code;
  await admin('PUT', '/api/v1/admin/settings', { cookie, body: { bannerText: '{party} </text><script>alert(4)</script>', legal: { impressum: evil, datenschutz: evil } } });
  for (const u of ['/api/v1/info', '/api/v1/legal', '/api/v1/admin/stats', '/api/v1/admin/devices', '/api/v1/admin/log?q=' + encodeURIComponent(evil)]) {
    const r = await admin('GET', u, { cookie });
    assert.match(r.headers.get('content-type'), /^application\/json/, u);
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  }
  const o = await call('GET', '/api/v1/designs/klassisch/overlay.png?o=quer&t=party');
  assert.deepStrictEqual([o.status, o.headers.get('content-type')], [200, 'image/png']);
  const t2 = await guest(from);
  assert.strictEqual((await upload(t2, await jpeg(), from)).status, 200, 'Abzug mit solchem Bannertext entsteht trotzdem');
  // Unbekannte Adressen spiegeln nichts als HTML zurück
  const nf = await call('GET', '/api/v1/' + encodeURIComponent(evil));
  assert.match(nf.headers.get('content-type'), /^application\/json/);
  // Schutz-Kopfzeilen auf der Seite selbst
  const page = await call('GET', '/');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp.split('script-src')[1].split(';')[0], /unsafe/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');

  // SQL
  const photos = db.prepare('SELECT COUNT(*) AS c FROM photos').get().c;
  for (const q of ["' OR '1'='1", "'; DROP TABLE photos;--", '%', "x' UNION SELECT value,1,1,1,1,1,1,1,1 FROM settings--"]) {
    const e = encodeURIComponent(q);
    for (const u of [`/api/v1/admin/log?q=${e}`, `/api/v1/admin/log?action=${e}`, `/api/v1/admin/photos?party=${e}`, `/api/v1/admin/photos?filter=${e}&limit=${e}&offset=${e}`, `/api/v1/admin/photos/${e}`]) {
      const r = await admin('GET', u, { cookie });
      assert.ok([200, 404].includes(r.status), u);
      assert.ok(!r.text.includes('smtp') && !r.text.includes('SQLITE'), u);
    }
    assert.strictEqual((await call('POST', '/api/v1/devices/join', { body: { code: q }, from: outside(16) })).status, 400);
  }
  assert.strictEqual((await admin('GET', "/api/v1/admin/photos?party=' OR '1'='1", { cookie })).body.items.length, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM photos').get().c, photos);

  // Mail: keine zusätzlichen Empfänger oder Kopfzeilen
  const up = await upload(t2, await jpeg(), from);
  for (const r of [['a@example.org\r\nBcc: opfer@example.org'], ['a@example.org\nSubject: x'], ['a@example.org, b@example.org'], ['<a@example.org>'], [{ address: 'a@example.org' }], ['a@example.org', 'b@example.org', 'c@example.org', 'd@example.org'], 'a@example.org\u0000']) {
    assert.strictEqual((await call('POST', `/api/v1/photos/${up.body.id}/mail`, { token: t2, from, body: { recipients: r } })).status, 400, JSON.stringify(r));
  }
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM mails').get().c, 0);

  // Kaputte, riesige und präparierte Anfragen: der Server bleibt stehen und verrät nichts
  const big = await call('PUT', '/api/v1/admin/settings', { cookie, headers: { 'X-Fotobox': '1' }, raw: JSON.stringify({ bannerText: 'x'.repeat(200_000) }), type: 'application/json' });
  assert.strictEqual(big.status, 413);
  const broken = await call('POST', '/api/v1/devices/join', { raw: '{"code": ', type: 'application/json', from: outside(17) });
  assert.strictEqual(broken.status, 400);
  assert.doesNotMatch(broken.text, /at .*\.js|SyntaxError|node_modules/);
  await call('PUT', '/api/v1/admin/settings', { cookie, headers: { 'X-Fotobox': '1' }, raw: '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"mail":{"__proto__":{"polluted":1}},"fixedCode":"AAA-AAA","nextcloud":{"enabled":true},"printers":[{"uri":"ipp://boese"}]}', type: 'application/json' });
  const s = await admin('GET', '/api/v1/admin/settings', { cookie });
  assert.deepStrictEqual([s.status, s.body.polluted, s.body.fixedCode, s.body.printers.length], [200, undefined, '', 0]);
  assert.strictEqual((await call('GET', '/api/v1/info')).body.polluted, undefined);
});

// ---------- Geheimnisse ----------
test('Geheimnisse: Passwörter stehen nirgends lesbar, auch nicht in der Datenbank', async () => {
  const cookie = login('admin');
  const smtp = 'smtp-' + crypto.randomBytes(9).toString('base64url');
  const cloud = 'cloud-' + crypto.randomBytes(9).toString('base64url');
  const wifi = 'wlan-' + crypto.randomBytes(9).toString('base64url');
  await admin('PUT', '/api/v1/admin/settings', { cookie, body: { mail: { host: 'smtp.example.org', from: 'foto@example.org', user: 'foto', pass: smtp }, wifi: { ssid: 'Doe', password: wifi } } });
  await admin('PUT', '/api/v1/admin/nextcloud', { cookie, body: { url: 'https://cloud.example.org', user: 'foto', pass: cloud } });
  // Speichern ohne Passwortfeld lässt das Passwort stehen
  await admin('PUT', '/api/v1/admin/settings', { cookie, body: { mail: { host: 'smtp2.example.org', pass: '' } } });
  const stored = db.prepare('SELECT key, value FROM settings').all().map((r) => r.value).join('\n');
  assert.ok(!stored.includes(smtp), 'SMTP-Passwort liegt verschlüsselt');
  assert.ok(!stored.includes(cloud), 'Nextcloud-Passwort liegt verschlüsselt');
  assert.match(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'mail'").get().value).pass, /^v1\./);
  for (const u of ['/api/v1/admin/settings', '/api/v1/admin/nextcloud', '/api/v1/admin/stats', '/api/v1/admin/log', '/api/v1/admin/log.csv']) {
    const r = await admin('GET', u, { cookie });
    assert.ok(!r.text.includes(smtp) && !r.text.includes(cloud), u);
  }
  assert.strictEqual((await admin('GET', '/api/v1/admin/settings', { cookie })).body.mail.passSet, true);
  // Ohne Anmeldung: weder Codes noch WLAN-Passwort noch Adressen
  const secret = fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8');
  for (const u of ['/api/v1/info', '/api/v1/health', '/api/v1/legal', '/api/v1/openapi.json', '/config.js']) {
    const r = await call('GET', u, { from: outside(18) });
    for (const bad of [partyCode, partyCode.replace('-', ''), wifi, smtp, cloud, secret, 'smtp2.example.org', 'cloud.example.org']) assert.ok(!r.text.includes(bad), `${u}: ${bad.slice(0, 6)}`);
  }
  assert.strictEqual(fs.statSync(path.join(dataDir, 'secret.key')).mode & 0o077, 0, 'secret.key ist nur für den Dienst lesbar');
});

// ---------- Codes raten ----------
test('Codes raten: Party-Code und Kopplungscode werden pro Anschluss und insgesamt gebremst', async () => {
  // Ein Anschluss mit IPv6 wechselt die Adresse innerhalb seines /64-Netzes
  let st = [];
  for (let i = 0; i < 22; i++) st.push((await call('POST', '/api/v1/devices/join', { body: { code: 'ZZZ' + String(100 + i) }, from: `2001:db8:1:2::${(i + 1).toString(16)}` })).status);
  assert.deepStrictEqual([st.slice(0, 20).every((x) => x === 404), st[20], st[21]], [true, 429, 429]);
  assert.strictEqual((await call('POST', '/api/v1/devices/join', { body: { code: partyCode }, from: '2001:db8:1:2:ffff::1' })).status, 429, 'auch der richtige Code kommt von dort nicht mehr durch');
  assert.strictEqual((await call('POST', '/api/v1/devices/join', { body: { code: partyCode }, from: '2001:db8:1:3::1' })).status, 200, 'ein anderer Anschluss ist nicht betroffen');
  // Kopplungscode (6 Ziffern): 10 Versuche pro Anschluss
  st = [];
  for (let i = 0; i < 11; i++) st.push((await call('POST', '/api/v1/devices/pair', { body: { code: String(100000 + i) }, from: outside(20) })).status);
  assert.deepStrictEqual([st.slice(0, 10).every((x) => x === 400), st[10]], [true, 429]);
  // Verteilt über viele Anschlüsse: Obergrenze über alle (40 Kopplungen, 400 Beitritte in 10 Minuten)
  st = [];
  for (let i = 0; i < 45; i++) st.push((await call('POST', '/api/v1/devices/pair', { body: { code: String(200000 + i) }, from: `198.51.100.${i + 1}` })).status);
  assert.ok(st.includes(429) && st.lastIndexOf(400) < 40, 'Kopplung insgesamt gebremst');
  st = [];
  for (let i = 0; i < 420; i++) st.push((await call('POST', '/api/v1/devices/join', { body: { code: 'YYY' + String(100 + i) }, from: `198.18.${i >> 8}.${i & 255}` })).status);
  assert.strictEqual(st[419], 429, 'Beitritt insgesamt gebremst');
  assert.ok(st.filter((x) => x === 404).length <= 400);
  // Ein benutzter oder abgelaufener Kopplungscode gilt nicht noch einmal
  db.prepare('INSERT INTO pairing_codes (code, expires_at, used) VALUES (?,?,1), (?,?,0)').run('111111', Date.now() + 60_000, '222222', Date.now() - 1);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM devices WHERE kind = 'box'").get().c, 0);
});
