'use strict';
// Static configuration: config.json + environment variables.
// Everything the admin can change in the web UI lives in the database instead (settings.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Until the rename the variables were called FOTOBOX_*. They still work; the new name wins if both are set and not empty.
const legacyEnv = Object.keys(process.env).filter((k) => k.startsWith('FOTOBOX_'));
for (const k of legacyEnv) {
  const n = 'PH' + k.slice(1); // FOTOBOX_X -> PHOTOBOX_X
  if (!process.env[n]) process.env[n] = process.env[k];
}
// Defaults of the container image (PHOTOBOX_DEFAULTS="PHOTOBOX_DATA_DIR=/data ...", separated by spaces, so values
// cannot contain spaces). They only fill environment variables that are still unset, so old FOTOBOX_* values and the
// user's own PHOTOBOX_* values both win over them. Like all environment variables they still win over config.json.
for (const pair of String(process.env.PHOTOBOX_DEFAULTS || '').split(/\s+/).filter(Boolean)) {
  const i = pair.indexOf('=');
  const k = pair.slice(0, i);
  if (i > 0 && k.startsWith('PHOTOBOX_') && !process.env[k]) process.env[k] = pair.slice(i + 1);
}
if (legacyEnv.length) console.warn(`Deprecated environment variables, please rename to PHOTOBOX_*: ${legacyEnv.join(', ')}`);

const ROOT = path.resolve(__dirname, '..');
const CONFIG_FILE = process.env.PHOTOBOX_CONFIG || path.join(ROOT, 'config.json');

const defaults = {
  port: 3000,
  host: '0.0.0.0',
  // Public address behind the reverse proxy (for QR codes, OIDC redirect, mails)
  publicUrl: 'https://photobox.example.org',
  // Which proxies may set X-Forwarded-For. Ideally only the proxy's IP, e.g. "192.168.1.5".
  trustProxy: 'loopback, uniquelocal',
  // Networks that count as the "home network" (emergency admin, optional print approval for remote guests)
  lanNetworks: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fc00::/7'],
  // Further origins allowed to use the API via CORS (only needed when the web UI is hosted elsewhere)
  corsOrigins: [],
  // Time zone for the automatic party date (empty = Europe/Berlin)
  timezone: '',
  dataDir: path.join(ROOT, 'data'),
  frontendDir: path.resolve(ROOT, '..', 'frontend'),
  // Sign-in. Usually set in the admin UI; values here or in PHOTOBOX_OIDC_* are fixed. See oidcsettings.js.
  oidc: {},
  emergencyAdmin: {
    enabled: false,
    // Create the hash with: npm run hash-password
    passwordHash: '',
  },
  // Printer address in the LAN. Can also be set in the admin UI under "Printers".
  printerHost: '',
  // 'ipp' = photos go straight to the printer via IPP (no CUPS needed). 'cups' = via CUPS, e.g. for a USB printer.
  printMode: 'ipp',
  dryRun: false,
};

function deepMerge(a, b) {
  const out = Array.isArray(a) ? [...a] : { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && a && typeof a[k] === 'object' && !Array.isArray(a[k])) {
      out[k] = deepMerge(a[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

let fileCfg = {};
if (fs.existsSync(CONFIG_FILE)) {
  fileCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}
const cfg = deepMerge(defaults, fileCfg);

// Environment variables win (secrets do not belong in files that get copied around)
const env = process.env;
if (env.PHOTOBOX_PORT) cfg.port = parseInt(env.PHOTOBOX_PORT, 10);
if (env.PHOTOBOX_PUBLIC_URL) cfg.publicUrl = env.PHOTOBOX_PUBLIC_URL;
if (env.PHOTOBOX_TRUST_PROXY) cfg.trustProxy = env.PHOTOBOX_TRUST_PROXY;
if (env.PHOTOBOX_DATA_DIR) cfg.dataDir = env.PHOTOBOX_DATA_DIR;
if (env.PHOTOBOX_PRINTER_HOST) cfg.printerHost = env.PHOTOBOX_PRINTER_HOST;
if (env.PHOTOBOX_PRINTER_URI) cfg.printerHost = env.PHOTOBOX_PRINTER_URI;
if (env.PHOTOBOX_PRINT_MODE) cfg.printMode = env.PHOTOBOX_PRINT_MODE;
if (env.PHOTOBOX_LAN_NETWORKS) cfg.lanNetworks = env.PHOTOBOX_LAN_NETWORKS.split(',').map((x) => x.trim()).filter(Boolean);
if (env.PHOTOBOX_HOST) cfg.host = env.PHOTOBOX_HOST;
if (env.PHOTOBOX_EMERGENCY_HASH) { cfg.emergencyAdmin.enabled = true; cfg.emergencyAdmin.passwordHash = env.PHOTOBOX_EMERGENCY_HASH; }
if (env.PHOTOBOX_TZ) cfg.timezone = env.PHOTOBOX_TZ;
if (env.PHOTOBOX_DRY_RUN === '1' || process.argv.includes('--dry-run')) cfg.dryRun = true;

// Server values that are set in config.json or the environment are fixed. The others can be set in the
// first-use setup or the admin area; they live in <data>/server.json (serversettings.js).
const SERVER_ENV = { publicUrl: 'PHOTOBOX_PUBLIC_URL', trustProxy: 'PHOTOBOX_TRUST_PROXY', lanNetworks: 'PHOTOBOX_LAN_NETWORKS', timezone: 'PHOTOBOX_TZ' };
// The example values from .env.example / config.example.json count as not set
const PLACEHOLDER = { publicUrl: 'https://photobox.example.org', trustProxy: 'loopback, uniquelocal' };
const given = (v, k) => v !== undefined && v !== '' && String(v).replace(/\/+$/, '') !== PLACEHOLDER[k];
cfg.serverFixed = Object.keys(SERVER_ENV).filter((k) => given(env[SERVER_ENV[k]], k) || given(fileCfg[k], k));
cfg.publicUrlSet = cfg.serverFixed.includes('publicUrl');

// Sign-in (OIDC): fields from config.json or the environment are fixed; the admin UI can set the others (oidcsettings.js).
const OIDC_ENV = {
  PHOTOBOX_OIDC_PROVIDER: 'provider', PHOTOBOX_OIDC_TENANT: 'tenantId', PHOTOBOX_OIDC_CLIENT_ID: 'clientId', PHOTOBOX_OIDC_ISSUER: 'issuer',
  PHOTOBOX_OIDC_CLIENT_SECRET: 'clientSecret', PHOTOBOX_OIDC_SCOPES: 'scopes', PHOTOBOX_OIDC_ROLE_CLAIM: 'roleClaim',
  PHOTOBOX_OIDC_ADMIN_ROLE: 'adminRole', PHOTOBOX_OIDC_HELPER_ROLE: 'helperRole', PHOTOBOX_OIDC_LABEL: 'label',
};
cfg.oidcFixed = {};
for (const k of ['provider', 'tenantId', 'clientId', 'issuer', 'scopes', 'roleClaim', 'adminRole', 'helperRole', 'label']) {
  if (fileCfg.oidc && typeof fileCfg.oidc[k] === 'string' && fileCfg.oidc[k]) cfg.oidcFixed[k] = fileCfg.oidc[k];
}
if (fileCfg.oidc && typeof fileCfg.oidc.enabled === 'boolean') cfg.oidcFixed.enabled = fileCfg.oidc.enabled;
for (const [name, k] of Object.entries(OIDC_ENV)) if (env[name]) cfg.oidcFixed[k] = env[name];
if (env.PHOTOBOX_OIDC_ENABLED === '0' || env.PHOTOBOX_OIDC_ENABLED === '1') cfg.oidcFixed.enabled = env.PHOTOBOX_OIDC_ENABLED === '1';
// A tenant without a provider means Entra ID (configuration of older versions)
if (cfg.oidcFixed.tenantId && !cfg.oidcFixed.provider) cfg.oidcFixed.provider = 'entra';

fs.mkdirSync(cfg.dataDir, { recursive: true });
fs.mkdirSync(path.join(cfg.dataDir, 'photos'), { recursive: true });

cfg.serverFile = path.join(cfg.dataDir, 'server.json');
try {
  const saved = JSON.parse(fs.readFileSync(cfg.serverFile, 'utf8'));
  for (const k of Object.keys(SERVER_ENV)) if (saved[k] !== undefined && !cfg.serverFixed.includes(k)) cfg[k] = saved[k];
  if (saved.publicUrl) cfg.publicUrlSet = true;
} catch { /* not set up in the web UI yet */ }
cfg.publicUrl = String(cfg.publicUrl).replace(/\/+$/, '');

// Secret key for signatures (links, cookies). Created once and kept.
const secretFile = path.join(cfg.dataDir, 'secret.key');
if (!fs.existsSync(secretFile)) {
  // No key and no database in the container: after an upgrade from Fotobox with Docker Compose this is usually the wrong volume
  const anyDb = ['photobox.db', 'fotobox.db'].some((f) => fs.existsSync(path.join(cfg.dataDir, f)));
  if (process.env.PHOTOBOX_DEFAULTS && !anyDb) {
    console.warn(`New data folder ${cfg.dataDir}. If you upgraded from Fotobox with Docker Compose, the old data is in the volume `
      + '<project>_fotobox-data, see the wiki: Installation, "Upgrading from Fotobox".');
  }
  fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
}
// Not a fixed value: the key is generated randomly and read from the data directory.
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
cfg.secret = fs.readFileSync(secretFile, 'utf8').trim();

module.exports = cfg;
