'use strict';
// Sicherheits-Bausteine: Heimnetz-Erkennung, Rate-Limits, Header, CORS, signierte Links, Mail-Prüfung.

const crypto = require('crypto');
const net = require('net');
const cfg = require('./config');

// ---------- Heimnetz ----------
function normalizeIp(ip) {
  if (!ip) return '';
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

const blockList = new net.BlockList();
for (const cidr of cfg.lanNetworks) {
  const [addr, bits] = cidr.split('/');
  const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
  // Ein Tippfehler in FOTOBOX_LAN_NETWORKS soll den Start nicht verhindern. Der Eintrag zählt dann einfach nicht als Heimnetz.
  try { blockList.addSubnet(addr, parseInt(bits, 10), type); } catch { console.error(`Ungültiges Netz in lanNetworks übersprungen: ${cidr}`); }
}

function isLan(ip) {
  const a = normalizeIp(ip);
  if (!a) return false;
  try { return blockList.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4'); } catch { return false; }
}

// ---------- Rate-Limits (im Speicher, gleitendes Fenster) ----------
const buckets = new Map();
function hit(key, max, windowMs) {
  const t = Date.now();
  let arr = buckets.get(key);
  if (!arr) { arr = []; buckets.set(key, arr); }
  while (arr.length && arr[0] <= t - windowMs) arr.shift();
  if (arr.length >= max) return false;
  arr.push(t);
  return true;
}
setInterval(() => {
  const t = Date.now();
  for (const [k, arr] of buckets) if (!arr.length || arr[arr.length - 1] < t - 3600_000) buckets.delete(k);
}, 600_000).unref();

// Ein Anschluss mit IPv6 hat fast beliebig viele Adressen. Gezählt wird deshalb pro /64-Netz, bei IPv4 pro Adresse.
function ipKey(ip) {
  const a = normalizeIp(ip);
  if (!net.isIPv6(a)) return a;
  const [head, tail = ''] = a.split('%')[0].split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

// Express-Middleware: limit('upload', 10, 5 * 60_000) zählt pro IP
const STAFF_FREE = new Set(['upload', 'print', 'mail', 'layout', 'design', 'share', 'nick']);
function limit(name, max, windowMs) {
  return (req, res, next) => {
    // Angemeldete Admins und Helfer werden beim Fotografieren, Drucken und Verschicken nicht gebremst.
    // Anmeldung, Notfall-Zugang und Codes bleiben für alle begrenzt.
    if (STAFF_FREE.has(name) && req.user && (req.user.role === 'admin' || req.user.role === 'helfer')) return next();
    if (!hit(`${name}|${ipKey(req.ip)}`, max, windowMs)) {
      return res.status(429).json({ error: 'Zu viele Anfragen. Bitte kurz warten.' });
    }
    next();
  };
}

// ---------- Header ----------
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Nichts von der Fotobox gehört in Suchmaschinen oder Web-Archive, auch keine Bilder oder API-Antworten
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
      "connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://login.microsoftonline.com"
  );
  next();
}

function cors(req, res, next) {
  const origin = req.get('origin');
  if (origin && cfg.corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Fotobox');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
}

// ---------- Signaturen ----------
function sign(data) {
  return crypto.createHmac('sha256', cfg.secret).update(data).digest('base64url');
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Zeitlich begrenzter Link auf eine Fotodatei
function signedFileUrl(photoId, variant, ttlMs = 15 * 60_000, download = false) {
  const exp = Date.now() + ttlMs;
  const sig = sign(`file|${photoId}|${variant}|${exp}`);
  return `/api/v1/files/${photoId}/${variant}?exp=${exp}&sig=${sig}${download ? '&dl=1' : ''}`;
}
function checkFileSig(photoId, variant, exp, sig) {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now()) return false;
  return safeEqual(sig || '', sign(`file|${photoId}|${variant}|${e}`));
}

// Link für die Download-Seite (QR-Code an der Box)
function signedShareToken(photoId, ttlMs = 15 * 60_000) {
  const exp = Date.now() + ttlMs;
  return { exp, sig: sign(`share|${photoId}|${exp}`) };
}
function checkShareToken(photoId, exp, sig) {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now()) return false;
  return safeEqual(sig || '', sign(`share|${photoId}|${e}`));
}

// ---------- Mailadressen ----------
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
function validEmail(s) {
  return typeof s === 'string' && s.length <= 200 && EMAIL_RE.test(s) && /\.[A-Za-z]{2,}$/.test(s);
}
function maskEmail(s) {
  const [u, d] = String(s).split('@');
  return `${u.slice(0, 1)}***@${d}`;
}

module.exports = { isLan, normalizeIp, ipKey, hit, limit, securityHeaders, cors, sign, safeEqual, signedFileUrl, checkFileSig, signedShareToken, checkShareToken, validEmail, maskEmail };
