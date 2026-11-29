'use strict';
// Anmeldung und Rollen
//  - Gast:  Gerät mit Token, angemeldet über den Party-Code
//  - Box:   Gerät mit Token, gekoppelt über einen Kopplungscode aus dem Admin
//  - Admin / Helfer: Microsoft Entra ID (OIDC), Rolle aus den App-Rollen; optional Notfall-Admin nur im Heimnetz

const crypto = require('crypto');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, sha256, activeParty } = require('./db');
const { sign, safeEqual, isLan } = require('./security');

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

// ---------- Geräte ----------
function deviceName(kind, ua) {
  if (kind === 'box') {
    const n = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE kind='box'").get().c + 1;
    return `Box ${n}`;
  }
  const s = String(ua || '');
  const type = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : 'Handy';
  const n = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE kind='gast'").get().c + 1;
  return `${type} von Gast ${n}`;
}

// Name, den ein Gast sich selbst gibt: freiwillig, kurz, ohne Steuerzeichen. Leer = kein Name.
const NICK_MAX = 30;
function cleanNick(v) {
  if (typeof v !== 'string') return '';
  const t = v.normalize('NFC').replace(/[\p{C}<>]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(t).slice(0, NICK_MAX).join('').trim();
}

// So steht ein Gerät im Protokoll und in der Verwaltung: "Anna (iPhone von Gast 3)"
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

// Gerät für einen angemeldeten Admin oder Helfer, ohne Code. Pro Anmeldung und Art gibt es genau eines:
// Beim erneuten Öffnen bekommt es nur einen neuen Schlüssel. Ohne die Anmeldung ist es wertlos (siehe readDevice).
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

// Ist der Gäste-Zugang für diese Party gerade offen?
function partyOpen(p) {
  if (!p || !p.active || !p.guest_open) return false;
  const t = now();
  if (p.starts_at && t < p.starts_at) return false;
  if (p.ends_at && t > p.ends_at) return false;
  return true;
}

// Middleware: liest "Authorization: Device <id>.<secret>" und hängt req.device an
function readDevice(req, res, next) {
  // Verankert, feste Längen, keine verschachtelten Wiederholungen: läuft in linearer Zeit.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  const h = req.get('authorization') || '';
  const m = /^Device ([a-f0-9]{18})\.([A-Za-z0-9_-]{20,64})$/.exec(h);
  if (m) {
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(m[1]);
    // Ein Gerät aus einer Anmeldung gilt nur, solange genau diese Anmeldung noch besteht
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

// Middleware: Gerät oder Admin nötig. Prüft Sperre und (für Gäste) ob die Party offen ist.
const BOX_OFF = 'Die Box-Ansicht ist gerade ausgeschaltet.';
function requireDevice(kinds = ['gast', 'box']) {
  return (req, res, next) => {
    if (!req.device && req.user && (req.user.role === 'admin' || req.user.role === 'helfer')) {
      req.party = activeParty();
      return next();
    }
    const d = req.device;
    if (!d) return res.status(401).json({ error: 'Gerät nicht angemeldet', code: 'no_device' });
    if (d.blocked) return res.status(403).json({ error: 'Dieses Gerät wurde gesperrt.', code: 'blocked' });
    if (!kinds.includes(d.kind)) return res.status(403).json({ error: 'Nicht erlaubt' });
    // Der Admin kann die Box-Ansicht abschalten. Gekoppelte Tablets bleiben gekoppelt, dürfen aber nichts mehr auslösen.
    if (d.kind === 'box' && settings.get('boxEnabled') === false) return res.status(403).json({ error: BOX_OFF, code: 'box_off' });
    if (d.kind === 'gast') {
      // Angemeldete Admins und Helfer folgen der aktiven Party und kommen auch bei gesperrtem Gäste-Zugang hinein
      // Das gilt auch, wenn das Gerät früher einmal mit einem Code beigetreten ist.
      const staff = !!d.staff_sid || isStaff(req);
      const p = staff ? activeParty() : db.prepare('SELECT * FROM parties WHERE id = ?').get(d.party_id);
      if (staff ? !p : !partyOpen(p)) return res.status(403).json({ error: 'Der Gäste-Zugang ist gerade geschlossen.', code: 'party_closed' });
      req.party = p;
    } else {
      req.party = activeParty();
    }
    next();
  };
}

// ---------- Admin-Sitzungen ----------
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
    // Der Notfall-Admin gilt nur im Heimnetz. Von außen zählt seine Anmeldung überhaupt nicht,
    // auch nicht für Fotos, Dateien oder das Fotografieren ohne Code.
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

// Rolle prüfen. Bei ändernden Anfragen zusätzlich CSRF-Schutz über den Header X-Fotobox.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Bitte anmelden', code: 'login' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Dafür fehlt dir die Berechtigung.' });
    if (req.method !== 'GET' && req.get('x-fotobox') !== '1') return res.status(403).json({ error: 'Ungültige Anfrage' });
    // Notfall-Admin gilt nur im Heimnetz
    if (req.user.user === 'notfall' && !isLan(req.ip)) return res.status(403).json({ error: 'Notfall-Zugang nur im Heimnetz' });
    next();
  };
}

// Abgelaufene Anmeldungen entfernen, samt der Geräte, die nur mit ihnen galten
function purgeSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  return db.prepare('DELETE FROM devices WHERE staff_sid IS NOT NULL AND staff_sid NOT IN (SELECT id_hash FROM sessions)').run().changes;
}
setInterval(() => { try { purgeSessions(); } catch (e) { console.error('Aufräumen der Anmeldungen:', e.message); } }, 3600_000).unref();

// ---------- Entra ID (OIDC) ----------
// openid-client 6 ist ein ES-Modul und wird deshalb erst bei Bedarf mit import() geladen.
let oidcPromise = null;
const REDIRECT = () => `${cfg.publicUrl}/api/v1/auth/callback`;
// Nur für Tests gibt es einen anderen Aussteller, und ohne TLS nur auf diesem Rechner.
function issuerUrl() {
  const u = new URL(process.env.FOTOBOX_OIDC_ISSUER || `https://login.microsoftonline.com/${cfg.oidc.tenantId}/v2.0`);
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Der Anmeldedienst muss über https erreichbar sein');
  return u;
}
function oidcClient() {
  if (!cfg.oidc.ready) return Promise.reject(new Error('Entra ID ist nicht eingerichtet'));
  if (!oidcPromise) {
    oidcPromise = import('openid-client').then(async (oidc) => {
      const server = issuerUrl();
      // Öffentlicher Client ohne Secret, abgesichert über PKCE
      const config = await oidc.discovery(server, cfg.oidc.clientId, undefined, oidc.None(),
        server.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined);
      return { oidc, config };
    }).catch((e) => { oidcPromise = null; throw e; });
  }
  return oidcPromise;
}

// Vorname aus der Anmeldung: der Anspruch given_name, sonst aus dem Anzeigenamen ("Zoë Doe" oder "Doe, Zoë")
function firstName(c) {
  if (typeof c.given_name === 'string' && c.given_name.trim()) return cleanNick(c.given_name);
  const n = typeof c.name === 'string' ? c.name.trim() : '';
  if (!n || n.includes('@')) return '';
  const part = n.includes(',') ? n.split(',')[1] : n;
  return cleanNick(part.trim().split(/\s+/)[0] || '');
}

// Fehler, deren Text der Benutzer sehen darf. Alles andere wird nur im Server-Log ausgegeben.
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
  if (!payload || !safeEqual(sig || '', sign('oidc|' + payload))) throw publicError('Anmeldung abgelaufen, bitte erneut versuchen');
  const t = JSON.parse(Buffer.from(payload, 'base64url').toString());
  if (t.exp < now()) throw publicError('Anmeldung abgelaufen, bitte erneut versuchen');

  const { oidc, config } = await oidcClient();
  // Die Adresse, unter der Microsoft zurückgeleitet hat: feste Rückruf-Adresse plus die Parameter dieser Anfrage
  const i = req.originalUrl.indexOf('?');
  const current = new URL(REDIRECT() + (i >= 0 ? req.originalUrl.slice(i) : ''));
  const tokens = await oidc.authorizationCodeGrant(config, current, {
    pkceCodeVerifier: t.verifier,
    expectedState: t.state,
    expectedNonce: t.nonce,
    idTokenExpected: true,
  });
  const c = tokens.claims();
  if (c.tid !== cfg.oidc.tenantId) throw publicError('Dieses Konto gehört nicht zum richtigen Mandanten.');
  const roles = Array.isArray(c.roles) ? c.roles : [];
  const role = roles.includes(cfg.oidc.adminRole) ? 'admin' : roles.includes(cfg.oidc.helperRole) ? 'helfer' : null;
  const user = c.preferred_username || c.email || c.oid;
  if (!role) {
    const err = publicError('Dein Konto hat keine Fotobox-Rolle. Bitte im Entra Admin Center zuweisen.');
    err.user = user;
    throw err;
  }
  createSession(res, req, { user, name: c.name || user, role, given: firstName(c) });
  return { user, role };
}

// ---------- Notfall-Admin (nur Heimnetz) ----------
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
