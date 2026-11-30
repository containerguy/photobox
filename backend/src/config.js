'use strict';
// Static configuration: config.json + environment variables.
// Everything the admin can change in the web UI lives in the database instead (settings.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_FILE = process.env.FOTOBOX_CONFIG || path.join(ROOT, 'config.json');

const defaults = {
  port: 3000,
  host: '0.0.0.0',
  // Public address behind the reverse proxy (for QR codes, OIDC redirect, mails)
  publicUrl: 'https://fotobox.example.org',
  // Which proxies may set X-Forwarded-For. Ideally only the proxy's IP, e.g. "192.168.1.5".
  trustProxy: 'loopback, uniquelocal',
  // Networks that count as the "home network" (emergency admin, optional print approval for remote guests)
  lanNetworks: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fc00::/7'],
  // Further origins allowed to use the API via CORS (only needed when the web UI is hosted elsewhere)
  corsOrigins: [],
  dataDir: path.join(ROOT, 'data'),
  frontendDir: path.resolve(ROOT, '..', 'frontend'),
  oidc: {
    enabled: true,
    tenantId: '',
    clientId: '',
    adminRole: 'Fotobox.Admin',
    helperRole: 'Fotobox.Helfer',
  },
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
if (env.FOTOBOX_PORT) cfg.port = parseInt(env.FOTOBOX_PORT, 10);
if (env.FOTOBOX_PUBLIC_URL) cfg.publicUrl = env.FOTOBOX_PUBLIC_URL;
if (env.FOTOBOX_TRUST_PROXY) cfg.trustProxy = env.FOTOBOX_TRUST_PROXY;
if (env.FOTOBOX_DATA_DIR) cfg.dataDir = env.FOTOBOX_DATA_DIR;
if (env.FOTOBOX_OIDC_TENANT) cfg.oidc.tenantId = env.FOTOBOX_OIDC_TENANT;
if (env.FOTOBOX_OIDC_CLIENT_ID) cfg.oidc.clientId = env.FOTOBOX_OIDC_CLIENT_ID;
if (env.FOTOBOX_PRINTER_HOST) cfg.printerHost = env.FOTOBOX_PRINTER_HOST;
if (env.FOTOBOX_PRINTER_URI) cfg.printerHost = env.FOTOBOX_PRINTER_URI;
if (env.FOTOBOX_PRINT_MODE) cfg.printMode = env.FOTOBOX_PRINT_MODE;
if (env.FOTOBOX_LAN_NETWORKS) cfg.lanNetworks = env.FOTOBOX_LAN_NETWORKS.split(',').map((x) => x.trim()).filter(Boolean);
if (env.FOTOBOX_HOST) cfg.host = env.FOTOBOX_HOST;
if (env.FOTOBOX_OIDC_ENABLED === '0') cfg.oidc.enabled = false;
if (env.FOTOBOX_EMERGENCY_HASH) { cfg.emergencyAdmin.enabled = true; cfg.emergencyAdmin.passwordHash = env.FOTOBOX_EMERGENCY_HASH; }
if (env.FOTOBOX_DRY_RUN === '1' || process.argv.includes('--dry-run')) cfg.dryRun = true;

cfg.publicUrl = String(cfg.publicUrl).replace(/\/+$/, '');
// Public client with PKCE: no client secret needed
cfg.oidc.ready = !!(cfg.oidc.enabled && cfg.oidc.tenantId && cfg.oidc.clientId);

fs.mkdirSync(cfg.dataDir, { recursive: true });
fs.mkdirSync(path.join(cfg.dataDir, 'photos'), { recursive: true });

// Secret key for signatures (links, cookies). Created once and kept.
const secretFile = path.join(cfg.dataDir, 'secret.key');
if (!fs.existsSync(secretFile)) {
  fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
}
// Not a fixed value: the key is generated randomly and read from the data directory.
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
cfg.secret = fs.readFileSync(secretFile, 'utf8').trim();

module.exports = cfg;
