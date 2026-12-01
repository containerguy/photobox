'use strict';
// Sign-in settings: Microsoft Entra ID or any OpenID Connect provider (Keycloak, Authentik, Authelia, Zitadel, Google, ...).
// Stored in the database and set in the admin UI. Fields from config.json or PHOTOBOX_OIDC_* are fixed and win.
// The client secret (optional, for confidential clients) is stored encrypted and never returned.

const cfg = require('./config');
const settings = require('./settings');
const box = require('./secretbox');

const PURPOSE = 'photobox-oidc';
const PROVIDERS = ['entra', 'oidc'];
const DEFAULTS = {
  enabled: true,
  provider: 'entra',
  tenantId: '',
  clientId: '',
  issuer: '',
  clientSecret: '',
  scopes: 'openid profile email',
  roleClaim: 'groups',
  adminRole: 'Photobox.Admin',
  helperRole: 'Photobox.Helper',
  label: '',
};
const FIELDS = Object.keys(DEFAULTS);

const stored = () => ({ ...DEFAULTS, ...(settings.get('oidc') || {}) });
const fixed = () => cfg.oidcFixed || {};

// Effective configuration, with the secret in plain text. Only for the server itself.
function effective() {
  const s = stored();
  const f = fixed();
  const out = { ...s, ...f };
  // Not a hardcoded secret: read from the environment or decrypted from the database
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  out.clientSecret = f.clientSecret || box.open(s.clientSecret, PURPOSE);
  if (!PROVIDERS.includes(out.provider)) out.provider = 'entra';
  // Entra ID always delivers the app roles in the "roles" claim
  if (out.provider === 'entra') out.roleClaim = 'roles';
  out.enabled = out.enabled !== false;
  out.ready = !!(out.enabled && out.clientId && (out.provider === 'entra' ? out.tenantId : out.issuer));
  return out;
}

// Discovery address: Entra from the tenant (a fixed issuer only replaces it in tests), otherwise the issuer
function discoveryUrl(c = effective()) {
  const raw = c.provider === 'entra' ? (fixed().issuer || `https://login.microsoftonline.com/${c.tenantId}/v2.0`) : c.issuer;
  const u = new URL(raw);
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The identity provider must be reachable via https');
  return u;
}

// For the admin UI: without the secret, with the fields that are fixed by the environment
function view() {
  const c = effective();
  const f = fixed();
  return {
    enabled: c.enabled, provider: c.provider, tenantId: c.tenantId, clientId: c.clientId, issuer: c.provider === 'entra' ? '' : c.issuer,
    scopes: c.scopes, roleClaim: c.roleClaim, adminRole: c.adminRole, helperRole: c.helperRole, label: c.label,
    secretSet: !!c.clientSecret, ready: c.ready,
    fixed: FIELDS.filter((k) => k in f),
    redirectUri: `${cfg.publicUrl}/api/v1/auth/callback`,
  };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plain = (v, max) => String(v ?? '').trim().slice(0, max);
function cleanIssuer(v) {
  const t = plain(v, 500);
  if (!t) return '';
  let u;
  try { u = new URL(t); } catch { throw new Error('The issuer is not a valid address. Example: https://id.example.org/realms/photobox'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The identity provider must be reachable via https');
  if (u.username || u.password || u.search || u.hash) throw new Error('The issuer must be a plain address without credentials or parameters.');
  return (u.origin + u.pathname).replace(/\/\.well-known\/openid-configuration$/, '').replace(/\/+$/, '');
}

// Who could still sign in if OIDC were gone? Without an emergency admin, nobody.
let emergencyAvailable = () => !!(cfg.emergencyAdmin.enabled && cfg.emergencyAdmin.passwordHash);
const setEmergencyCheck = (fn) => { emergencyAvailable = fn; };

let onChange = () => {};
const changed = (fn) => { onChange = fn; };

function save(patch) {
  const b = patch || {};
  const cur = stored();
  const next = { ...cur };
  const before = effective();
  if (b.enabled !== undefined) next.enabled = !!b.enabled;
  if (b.provider !== undefined) {
    if (!PROVIDERS.includes(b.provider)) throw new Error('Unknown sign-in provider');
    next.provider = b.provider;
  }
  if (b.tenantId !== undefined) {
    next.tenantId = plain(b.tenantId, 36);
    if (next.tenantId && !GUID.test(next.tenantId)) throw new Error('The tenant id is a GUID, e.g. 00000000-0000-0000-0000-000000000000.');
  }
  if (b.clientId !== undefined) {
    next.clientId = plain(b.clientId, 200);
    if (/[\s\u0000-\u001f]/.test(next.clientId)) throw new Error('The client id must not contain spaces.');
  }
  if (b.issuer !== undefined) next.issuer = cleanIssuer(b.issuer);
  if (b.scopes !== undefined) {
    const list = plain(b.scopes, 300).split(/\s+/).filter(Boolean);
    if (list.some((x) => !/^[\w:./-]{1,80}$/.test(x))) throw new Error('Invalid scope.');
    if (!list.includes('openid')) list.unshift('openid');
    next.scopes = [...new Set(list)].join(' ');
  }
  if (b.roleClaim !== undefined) {
    next.roleClaim = plain(b.roleClaim, 120) || DEFAULTS.roleClaim;
    if (!/^[\w:./-]+$/.test(next.roleClaim)) throw new Error('Invalid claim name.');
  }
  for (const k of ['adminRole', 'helperRole']) {
    if (b[k] !== undefined) next[k] = plain(b[k], 120);
  }
  if (!next.adminRole) throw new Error('Please enter the value for the admin role.');
  if (b.label !== undefined) next.label = plain(b.label, 40);
  // Empty secret field = unchanged. Removing works explicitly via clearSecret.
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  if (typeof b.clientSecret === 'string' && b.clientSecret) next.clientSecret = box.seal(b.clientSecret.slice(0, 500), PURPOSE);
  if (b.clearSecret) next.clientSecret = '';

  settings.setInternal('oidc', next);
  const after = effective();
  if (before.ready && !after.ready && !emergencyAvailable()) {
    settings.setInternal('oidc', cur);
    throw new Error('Without sign-in nobody could reach the admin area anymore. Set up the emergency admin first.');
  }
  onChange();
  return view();
}

module.exports = { effective, view, save, discoveryUrl, cleanIssuer, setEmergencyCheck, changed, PROVIDERS, DEFAULTS };
