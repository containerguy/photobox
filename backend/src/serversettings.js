'use strict';
// Server values that used to need environment variables: public address, trusted proxies, home network, time zone.
// Set in the first-use setup or the admin area, stored in <data>/server.json and applied right away.
// Values from the environment or config.json are fixed and win (cfg.serverFixed).

const fs = require('fs');
const net = require('net');
const cfg = require('./config');

const KEYS = ['publicUrl', 'trustProxy', 'lanNetworks', 'timezone'];
const NAMED_PROXIES = ['loopback', 'linklocal', 'uniquelocal'];
const listeners = [];
const onChange = (fn) => listeners.push(fn);

const list = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean);

function cidrOk(entry, allowPlainIp) {
  const [addr, bits, extra] = entry.split('/');
  if (extra !== undefined) return false;
  const v = net.isIP(addr);
  if (!v) return false;
  if (bits === undefined) return allowPlainIp;
  if (!/^\d{1,3}$/.test(bits)) return false;
  return Number(bits) <= (v === 6 ? 128 : 32);
}

function cleanUrl(v) {
  const t = String(v || '').trim();
  let u;
  try { u = new URL(t); } catch { throw new Error('That is not a valid address. Example: https://photobox.example.org'); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error('The address must start with https://.');
  if (u.username || u.password || u.search || u.hash) throw new Error('Please enter only the address, for example https://photobox.example.org');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function cleanTimezone(v) {
  const tz = String(v || '').trim();
  if (!tz) return '';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw new Error('Unknown time zone. Example: Europe/Berlin'); }
  return tz;
}

function view() {
  return {
    publicUrl: cfg.publicUrl,
    trustProxy: String(cfg.trustProxy),
    lanNetworks: list(cfg.lanNetworks).join(', '),
    timezone: cfg.timezone || '',
    fixed: KEYS.filter((k) => cfg.serverFixed.includes(k)),
  };
}

function save(patch) {
  const b = patch || {};
  const next = {};
  for (const k of KEYS) {
    if (b[k] === undefined || cfg.serverFixed.includes(k)) continue;
    if (k === 'publicUrl') next.publicUrl = cleanUrl(b.publicUrl);
    if (k === 'trustProxy') {
      const l = list(b.trustProxy);
      if (!l.length) throw new Error('Please enter at least one proxy, for example uniquelocal.');
      const bad = l.find((x) => !NAMED_PROXIES.includes(x) && !cidrOk(x, true));
      if (bad) throw new Error(`Invalid proxy entry: ${bad}`);
      next.trustProxy = l.join(', ');
    }
    if (k === 'lanNetworks') {
      const l = list(b.lanNetworks);
      if (!l.length) throw new Error('Please enter at least one network, for example 192.168.1.0/24.');
      const bad = l.find((x) => !cidrOk(x, false));
      if (bad) throw new Error(`Invalid network: ${bad}. Example: 192.168.1.0/24`);
      next.lanNetworks = l;
    }
    if (k === 'timezone') next.timezone = cleanTimezone(b.timezone);
  }
  if (!Object.keys(next).length) return view();
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(cfg.serverFile, 'utf8')); } catch { /* first time */ }
  fs.writeFileSync(cfg.serverFile, JSON.stringify({ ...saved, ...next }, null, 2), { mode: 0o600 });
  Object.assign(cfg, next);
  for (const fn of listeners) { try { fn(cfg); } catch (e) { console.error('Server settings:', e.message); } }
  return view();
}

module.exports = { view, save, onChange, KEYS };
