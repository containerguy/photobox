'use strict';
// Sign-in and roles
//  - Guest ("gast"): device with token, joined via the party code
//  - Box: device with token, paired via a pairing code from the admin area
//  - Admin / helper ("helfer"): Microsoft Entra ID (OIDC), role from the app roles; optional emergency admin, home network only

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

// ---------- Entra ID (OIDC) ----------
// openid-client 6 is an ES module and is therefore only loaded with import() when needed.
let oidcPromise = null;
const REDIRECT = () => `${cfg.publicUrl}/api/v1/auth/callback`;
// Only tests use another issuer, and without TLS only on this machine.
function issuerUrl() {
  const u = new URL(process.env.PHOTOBOX_OIDC_ISSUER || `https://login.microsoftonline.com/${cfg.oidc.tenantId}/v2.0`);
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The identity provider must be reachable via https');
  return u;
}
function oidcClient() {
  if (!cfg.oidc.ready) return Promise.reject(new Error('Entra ID is not set up'));
  if (!oidcPromise) {
    oidcPromise = import('openid-client').then(async (oidc) => {
      const server = issuerUrl();
      // Public client without a secret, secured via PKCE
      const config = await oidc.discovery(server, cfg.oidc.clientId, undefined, oidc.None(),
        server.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined);
      return { oidc, config };
    }).catch((e) => { oidcPromise = null; throw e; });
  }
  return oidcPromise;
}

// First name from the sign-in: the given_name claim, otherwise from the display name ("Jane Doe" or "Doe, Jane")
function firstName(c) {
  if (typeof c.given_name === 'string' && c.given_name.trim()) return cleanNick(c.given_name);
  const n = typeof c.name === 'string' ? c.name.trim() : '';
  if (!n || n.includes('@')) return '';
  const part = n.includes(',') ? n.split(',')[1] : n;
  return cleanNick(part.trim().split(/\s+/)[0] || '');
}

// Errors whose text the user may see. Everything else only goes to the server log.
function publicError(msg) { const e = new Error(msg); e.public = true; return e; }

async function oidcStart(req, res) {
  const { oidc, config } = await oidcClient();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const verifier = oidc.randomPKCECodeVerifier();
  const payload = Buffer.from(JSON.stringify({ state, nonce, verifier, exp: now() + 10 * 60_000 })).toString('base64url');
  setCookie(res, req, OIDC_COOKIE, `${payload}.${sign('oidc|' + payload)}`, 10 * 60_000);
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: REDIRECT(),
    scope: 'openid profile email',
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

  const { oidc, config } = await oidcClient();
  // The address Microsoft redirected to: fixed callback address plus the parameters of this request
  const i = req.originalUrl.indexOf('?');
  const current = new URL(REDIRECT() + (i >= 0 ? req.originalUrl.slice(i) : ''));
  const tokens = await oidc.authorizationCodeGrant(config, current, {
    pkceCodeVerifier: t.verifier,
    expectedState: t.state,
    expectedNonce: t.nonce,
    idTokenExpected: true,
  });
  const c = tokens.claims();
  if (c.tid !== cfg.oidc.tenantId) throw publicError('This account does not belong to the right tenant.');
  const roles = Array.isArray(c.roles) ? c.roles : [];
  // Old default role names from before the rename to Photobox keep working
  // (only while the default names are configured, so custom role names are never widened)
  const has = (r, def, legacy) => roles.includes(r) || (r === def && roles.includes(legacy));
  const role = has(cfg.oidc.adminRole, 'Photobox.Admin', 'Fotobox.Admin') ? 'admin' : has(cfg.oidc.helperRole, 'Photobox.Helper', 'Fotobox.Helfer') ? 'helfer' : null;
  const user = c.preferred_username || c.email || c.oid;
  if (!role) {
    const err = publicError('Your account has no Photobox role. Please assign one in the Entra admin center.');
    err.user = user;
    throw err;
  }
  createSession(res, req, { user, name: c.name || user, role, given: firstName(c) });
  return { user, role };
}

// Sign-in shows in the list of integrations. For now it is configured via environment variables only.
features.register({
  id: 'login',
  on: () => !!cfg.oidc.enabled,
  ready: () => !!cfg.oidc.ready,
  provider: () => 'entra',
  locked: () => 'Sign-in is configured via environment variables (FOTOBOX_OIDC_*).',
  set: () => {},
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
  oidcStart, oidcCallback, firstName, hashPassword, verifyPassword,
};
