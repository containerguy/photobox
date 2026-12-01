'use strict';
// Sign-in and roles
//  - Guest ("gast"): device with token, joined via the party code
//  - Box: device with token, paired via a pairing code from the admin area
//  - Admin / helper ("helfer"): OpenID Connect (Microsoft Entra ID or any provider), role from a claim; optional emergency admin, home network only

const crypto = require('crypto');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, sha256, activeParty } = require('./db');
const { sign, safeEqual, isLan } = require('./security');
const features = require('./features');

const SESSION_COOKIE = 'fb_session';
const OIDC_COOKIE = 'fb_oidc';
const SESSION_TTL = 12 * 3600_000;

// ---------- Cookies ----------
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* kaputtes Cookie ignorieren */ } }
  }
  return out;
}
function setCookie(res, req, name, value, maxAgeMs) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (req.secure) parts.push('Secure');
  parts.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
  res.append('Set-Cookie', parts.join('; '));
}

// ---------- Devices ----------
function deviceName(kind, ua) {
  if (kind === 'box') {
    const n = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE kind='box'").get().c + 1;
    return `Box ${n}`;
  }
  const s = String(ua || '');
  const type = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : 'Phone';
  const n = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE kind='gast'").get().c + 1;
  return `${type} of guest ${n}`;
}

// Name a guest gives themselves: optional, short, no control characters. Empty = no name.
const NICK_MAX = 30;
function cleanNick(v) {
  if (typeof v !== 'string') return '';
  const t = v.normalize('NFC').replace(/[\p{C}<>]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(t).slice(0, NICK_MAX).join('').trim();
}

// How a device appears in the log and the admin area: "Anna (iPhone of guest 3)"
function deviceLabel(d) {
  if (!d) return 'Unbekannt';
  return d.nick ? `${d.nick} (${d.name})` : d.name;
}

function createDevice(kind, req, partyId, nick = '') {
  const id = newId(9);
  const secret = crypto.randomBytes(24).toString('base64url');
  const t = now();
  const name = deviceName(kind, req.get('user-agent'));
  const n = kind === 'gast' ? cleanNick(nick) || null : null;
  db.prepare('INSERT INTO devices (id,token_hash,kind,name,nick,user_agent,party_id,created_at,last_seen,last_ip) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, sha256(secret), kind, name, n, String(req.get('user-agent') || '').slice(0, 300), partyId, t, t, req.ip);
  return { id, token: `${id}.${secret}`, name, nick: n };
}

// Device for a signed-in admin or helper, without a code. There is exactly one per sign-in and kind:
// when opened again it only gets a new key. Without the sign-in it is worthless (see readDevice).
function staffDevice(kind, req, partyId, nick = '') {
  const sid = req.user.sidHash;
  const old = db.prepare('SELECT * FROM devices WHERE staff_sid = ? AND kind = ?').get(sid, kind);
  if (old) {
    const secret = crypto.randomBytes(24).toString('base64url');
    db.prepare('UPDATE devices SET token_hash = ?, party_id = ?, last_seen = ?, last_ip = ? WHERE id = ?').run(sha256(secret), partyId, now(), req.ip, old.id);
    return { id: old.id, token: `${old.id}.${secret}`, name: old.name, nick: old.nick, created: false };
  }
  const d = createDevice(kind, req, partyId, nick);
  const name = `${d.name} · ${String(req.user.name || req.user.user).slice(0, 40)}`;
  db.prepare('UPDATE devices SET staff_sid = ?, name = ? WHERE id = ?').run(sid, name, d.id);
  return { ...d, name, created: true };
}
const isStaff = (req) => !!(req.user && (req.user.role === 'admin' || req.user.role === 'helfer'));

// Is guest access open for this party right now?
function partyOpen(p) {
  if (!p || !p.active || !p.guest_open) return false;
  const t = now();
  if (p.starts_at && t < p.starts_at) return false;
  if (p.ends_at && t > p.ends_at) return false;
  return true;
}

// Middleware: reads "Authorization: Device <id>.<secret>" and attaches req.device
function readDevice(req, res, next) {
  // Anchored, fixed lengths, no nested repetition: runs in linear time.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  const h = req.get('authorization') || '';
  const m = /^Device ([a-f0-9]{18})\.([A-Za-z0-9_-]{20,64})$/.exec(h);
  if (m) {
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(m[1]);
    // A device from a sign-in is only valid while exactly this sign-in still exists
    const staffOk = d && (!d.staff_sid || (isStaff(req) && req.user.sidHash === d.staff_sid));
    if (d && staffOk && safeEqual(d.token_hash, sha256(m[2]))) {
      req.device = d;
      if (now() - d.last_seen > 30_000 || d.last_ip !== req.ip) {
        db.prepare('UPDATE devices SET last_seen = ?, last_ip = ? WHERE id = ?').run(now(), req.ip, d.id);
      }
    }
  }
  next();
}

// Middleware: device or admin required. Checks blocking and (for guests) whether the party is open.
const BOX_OFF = 'The box view is switched off right now.';
function requireDevice(kinds = ['gast', 'box']) {
  return (req, res, next) => {
    if (!req.device && req.user && (req.user.role === 'admin' || req.user.role === 'helfer')) {
      req.party = activeParty();
      return next();
    }
    const d = req.device;
    if (!d) return res.status(401).json({ error: 'Device not registered', code: 'no_device' });
    if (d.blocked) return res.status(403).json({ error: 'This device has been blocked.', code: 'blocked' });
    if (!kinds.includes(d.kind)) return res.status(403).json({ error: 'Not allowed' });
    // The admin can switch the box view off. Paired tablets stay paired but may no longer trigger anything.
    if (d.kind === 'box' && settings.get('boxEnabled') === false) return res.status(403).json({ error: BOX_OFF, code: 'box_off' });
    if (d.kind === 'gast') {
      // Signed-in admins and helpers follow the active party and get in even when guest access is locked.
      // This also applies if the device joined with a code earlier.
      const staff = !!d.staff_sid || isStaff(req);
      const p = staff ? activeParty() : db.prepare('SELECT * FROM parties WHERE id = ?').get(d.party_id);
      if (staff ? !p : !partyOpen(p)) return res.status(403).json({ error: 'Guest access is closed right now.', code: 'party_closed' });
      req.party = p;
    } else {
      req.party = activeParty();
    }
    next();
  };
}

// ---------- Admin sessions ----------
function createSession(res, req, { user, name, role, given = '' }) {
  const sid = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id_hash,user,name,role,given,created_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sha256(sid), user, name, role, cleanNick(given) || null, now(), now() + SESSION_TTL);
  setCookie(res, req, SESSION_COOKIE, sid, SESSION_TTL);
}

function readSession(req, res, next) {
  const sid = parseCookies(req)[SESSION_COOKIE];
  if (sid) {
    const s = db.prepare('SELECT * FROM sessions WHERE id_hash = ? AND expires_at > ?').get(sha256(sid), now());
    // The emergency admin is only valid in the home network. From outside, its sign-in doesn't count at all,
    // not even for photos, files or taking photos without a code.
    if (s && !(s.user === 'notfall' && !isLan(req.ip))) req.user = { user: s.user, name: s.name, role: s.role, given: s.given || '', sidHash: s.id_hash };
  }
  next();
}

function destroySession(req, res) {
  if (req.user) {
    db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(req.user.sidHash);
    db.prepare('DELETE FROM devices WHERE staff_sid = ?').run(req.user.sidHash);
  }
  setCookie(res, req, SESSION_COOKIE, '', 0);
}

// Check the role. Changing requests additionally need CSRF protection via the X-Photobox header
// (X-Fotobox from older cached web UIs counts as well).
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in', code: 'login' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'You do not have permission for this.' });
    if (req.method !== 'GET' && req.get('x-photobox') !== '1' && req.get('x-fotobox') !== '1') return res.status(403).json({ error: 'Invalid request' });
    // The emergency admin is only valid in the home network
    if (req.user.user === 'notfall' && !isLan(req.ip)) return res.status(403).json({ error: 'Emergency access only in the home network' });
    next();
  };
}

// Remove expired sign-ins, together with the devices that were only valid with them
function purgeSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  return db.prepare('DELETE FROM devices WHERE staff_sid IS NOT NULL AND staff_sid NOT IN (SELECT id_hash FROM sessions)').run().changes;
}
setInterval(() => { try { purgeSessions(); } catch (e) { console.error('Cleaning up sign-ins:', e.message); } }, 3600_000).unref();

// ---------- Sign-in via OpenID Connect (Entra ID or any provider) ----------
// openid-client 6 is an ES module and is therefore only loaded with import() when needed.
const oidcSettings = require('./oidcsettings');

let oidcPromise = null;
let oidcKey = '';
const REDIRECT = () => `${cfg.publicUrl}/api/v1/auth/callback`;
oidcSettings.changed(() => { oidcPromise = null; });

function oidcClient() {
  const c = oidcSettings.effective();
  if (!c.ready) return Promise.reject(new Error('Sign-in is not set up'));
  const key = JSON.stringify([c.provider, c.tenantId, c.clientId, c.issuer, c.clientSecret]);
  if (!oidcPromise || key !== oidcKey) {
    oidcKey = key;
    const p = import('openid-client').then(async (oidc) => {
      const server = oidcSettings.discoveryUrl(c);
      // With a secret: confidential client. Without: public client. PKCE is used in both cases.
      const auth = c.clientSecret ? oidc.ClientSecretPost(c.clientSecret) : oidc.None();
      const config = await oidc.discovery(server, c.clientId, undefined, auth,
        server.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined);
      return { oidc, config, c };
    });
    oidcPromise = p;
    p.catch(() => { if (oidcPromise === p) oidcPromise = null; });
  }
  return oidcPromise;
}

// Check the settings: can the provider be reached and does it speak OIDC?
async function oidcTest() {
  oidcPromise = null;
  const { config, c } = await oidcClient();
  const m = config.serverMetadata();
  return { ok: true, issuer: m.issuer, provider: c.provider, endSession: !!m.end_session_endpoint };
}

// First name from the sign-in: the given_name claim, otherwise from the display name ("Jane Doe" or "Doe, Jane")
function firstName(c) {
  if (typeof c.given_name === 'string' && c.given_name.trim()) return cleanNick(c.given_name);
  const n = typeof c.name === 'string' ? c.name.trim() : '';
  if (!n || n.includes('@')) return '';
  const part = n.includes(',') ? n.split(',')[1] : n;
  return cleanNick(part.trim().split(/\s+/)[0] || '');
}

// Values of the role claim: an exact name ("https://example.org/roles") or a path ("realm_access.roles").
// Arrays, or strings separated by spaces or commas.
function claimValues(claims, name) {
  const own = (o, k) => o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  let v = own(claims, name) ? claims[name] : undefined;
  if (v === undefined) v = String(name).split('.').reduce((o, k) => (own(o, k) ? o[k] : undefined), claims);
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  return [];
}
function roleFrom(claims, c) {
  const values = claimValues(claims, c.roleClaim);
  // Old default role names from before the rename to Photobox keep working
  // (only while the default names are configured, so custom role names are never widened)
  const has = (r, def, legacy) => !!r && (values.includes(r) || (r === def && values.includes(legacy)));
  if (has(c.adminRole, 'Photobox.Admin', 'Fotobox.Admin')) return 'admin';
  if (has(c.helperRole, 'Photobox.Helper', 'Fotobox.Helfer')) return 'helfer';
  return null;
}

// Errors whose text the user may see. Everything else only goes to the server log.
function publicError(msg) { const e = new Error(msg); e.public = true; return e; }

async function oidcStart(req, res) {
  const { oidc, config, c } = await oidcClient();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const verifier = oidc.randomPKCECodeVerifier();
  const payload = Buffer.from(JSON.stringify({ state, nonce, verifier, exp: now() + 10 * 60_000 })).toString('base64url');
  setCookie(res, req, OIDC_COOKIE, `${payload}.${sign('oidc|' + payload)}`, 10 * 60_000);
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: REDIRECT(),
    scope: c.scopes || 'openid profile email',
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    response_mode: 'query',
  });
  res.redirect(url.href);
}

async function oidcCallback(req, res) {
  const raw = parseCookies(req)[OIDC_COOKIE] || '';
  setCookie(res, req, OIDC_COOKIE, '', 0);
  const [payload, sig] = raw.split('.');
  if (!payload || !safeEqual(sig || '', sign('oidc|' + payload))) throw publicError('Sign-in expired, please try again');
  const t = JSON.parse(Buffer.from(payload, 'base64url').toString());
  if (t.exp < now()) throw publicError('Sign-in expired, please try again');

  const { oidc, config, c } = await oidcClient();
  // The address the provider redirected to: fixed callback address plus the parameters of this request
  const i = req.originalUrl.indexOf('?');
  const current = new URL(REDIRECT() + (i >= 0 ? req.originalUrl.slice(i) : ''));
  const tokens = await oidc.authorizationCodeGrant(config, current, {
    pkceCodeVerifier: t.verifier,
    expectedState: t.state,
    expectedNonce: t.nonce,
    idTokenExpected: true,
  });
  let claims = tokens.claims();
  if (c.provider === 'entra' && claims.tid !== c.tenantId) throw publicError('This account does not belong to the right tenant.');
  // Some providers only put groups and roles into the userinfo answer, not into the ID token
  if (c.provider !== 'entra' && !claimValues(claims, c.roleClaim).length && config.serverMetadata().userinfo_endpoint && tokens.access_token) {
    try {
      const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
      claims = { ...info, ...claims, [c.roleClaim]: claimValues(info, c.roleClaim) };
    } catch (e) { console.error('Sign-in, userinfo:', e.message); }
  }
  const role = roleFrom(claims, c);
  const user = String(claims.preferred_username || claims.email || claims.oid || claims.sub).slice(0, 200);
  if (!role) {
    const err = publicError(c.provider === 'entra'
      ? 'Your account has no Photobox role. Please assign one in the Entra admin center.'
      : 'Your account has no Photobox role. Please assign one in your identity provider.');
    err.user = user;
    throw err;
  }
  createSession(res, req, { user, name: String(claims.name || user).slice(0, 200), role, given: firstName(claims) });
  return { user, role };
}

// Where to go after signing out: the end_session_endpoint of the provider, if it has one
async function logoutUrl() {
  const back = cfg.publicUrl + '/';
  try {
    const { oidc, config } = await oidcClient();
    if (!config.serverMetadata().end_session_endpoint) return '/';
    return oidc.buildEndSessionUrl(config, { post_logout_redirect_uri: back, client_id: config.clientMetadata().client_id }).href;
  } catch {
    return '/';
  }
}

// Sign-in shows in the list of integrations
features.register({
  id: 'login',
  on: () => oidcSettings.effective().enabled,
  ready: () => oidcSettings.effective().ready,
  provider: () => oidcSettings.effective().provider,
  locked: () => ('enabled' in (cfg.oidcFixed || {}) ? 'Switched on or off via PHOTOBOX_OIDC_ENABLED.' : ''),
  set: (v) => oidcSettings.save({ enabled: v }),
});

// ---------- Emergency admin (home network only) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const want = Buffer.from(keyHex, 'hex');
  if (want.length !== 32) return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(key, want);
}

module.exports = {
  readDevice, requireDevice, createDevice, staffDevice, isStaff, partyOpen, cleanNick, deviceLabel, NICK_MAX,
  readSession, requireRole, createSession, destroySession, purgeSessions,
  oidcStart, oidcCallback, oidcTest, logoutUrl, claimValues, firstName, hashPassword, verifyPassword,
};
