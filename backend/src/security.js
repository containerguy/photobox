'use strict';
// Security building blocks: home network detection, rate limits, headers, CORS, signed links, mail address checks.

const crypto = require('crypto');
const net = require('net');
const cfg = require('./config');

// ---------- Home network ----------
function normalizeIp(ip) {
  if (!ip) return '';
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

let blockList = new net.BlockList();
// Built at start and again when the home network is changed in the admin area (serversettings.js)
function buildLan(networks = cfg.lanNetworks) {
  const next = new net.BlockList();
  for (const cidr of networks) {
    const [addr, bits] = String(cidr).split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    // A typo in PHOTOBOX_LAN_NETWORKS must not prevent the start. The entry then simply does not count as home network.
    try { next.addSubnet(addr, parseInt(bits, 10), type); } catch { console.error(`Skipped invalid network in lanNetworks: ${cidr}`); }
  }
  blockList = next;
}
buildLan();
require('./serversettings').onChange((c) => buildLan(c.lanNetworks));

function isLan(ip) {
  const a = normalizeIp(ip);
  if (!a) return false;
  try { return blockList.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4'); } catch { return false; }
}

// ---------- Rate limits (in memory, sliding window) ----------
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

// An IPv6 connection has almost any number of addresses. Counting is therefore per /64 network, for IPv4 per address.
function ipKey(ip) {
  const a = normalizeIp(ip);
  if (!net.isIPv6(a)) return a;
  const [head, tail = ''] = a.split('%')[0].split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

// Express middleware: limit('upload', 10, 5 * 60_000) counts per IP
const STAFF_FREE = new Set(['upload', 'print', 'mail', 'layout', 'design', 'share', 'nick']);
function limit(name, max, windowMs) {
  return (req, res, next) => {
    // Signed-in admins and helpers are not slowed down when taking, printing and sending photos.
    // Sign-in, emergency access and codes stay limited for everyone.
    if (STAFF_FREE.has(name) && req.user && (req.user.role === 'admin' || req.user.role === 'helfer')) return next();
    if (!hit(`${name}|${ipKey(req.ip)}`, max, windowMs)) {
      return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    }
    next();
  };
}

// ---------- Headers ----------
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Nothing from the Photobox belongs in search engines or web archives, including images and API responses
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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Photobox, X-Fotobox');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
}

// ---------- Signatures ----------
function sign(data) {
  return crypto.createHmac('sha256', cfg.secret).update(data).digest('base64url');
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Time-limited link to a photo file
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

// Link for the download page (QR code at the box)
function signedShareToken(photoId, ttlMs = 15 * 60_000) {
  const exp = Date.now() + ttlMs;
  return { exp, sig: sign(`share|${photoId}|${exp}`) };
}
function checkShareToken(photoId, exp, sig) {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now()) return false;
  return safeEqual(sig || '', sign(`share|${photoId}|${e}`));
}

// ---------- Mail addresses ----------
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
function validEmail(s) {
  return typeof s === 'string' && s.length <= 200 && EMAIL_RE.test(s) && /\.[A-Za-z]{2,}$/.test(s);
}
function maskEmail(s) {
  const [u, d] = String(s).split('@');
  return `${u.slice(0, 1)}***@${d}`;
}

module.exports = { isLan, normalizeIp, ipKey, hit, limit, securityHeaders, cors, sign, safeEqual, signedFileUrl, checkFileSig, signedShareToken, checkShareToken, validEmail, maskEmail };
