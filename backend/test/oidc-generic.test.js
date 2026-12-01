'use strict';
// Sign-in via any OpenID Connect provider, set up in the admin UI: confidential client, roles from a configurable claim,
// fallback to userinfo, sign-out via end_session_endpoint, and protection against locking everybody out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const CLIENT = 'photobox-generic';
process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-oidc-generic-'));
process.env.PHOTOBOX_PUBLIC_URL = 'https://photobox.example.org';
for (const k of Object.keys(process.env)) if (k.startsWith('PHOTOBOX_OIDC_')) delete process.env[k];

const cfg = require('../src/config');
const { db } = require('../src/db');
const auth = require('../src/auth');
const oidcSettings = require('../src/oidcsettings');
const settings = require('../src/settings');
const features = require('../src/features');

// Secret generated at runtime, so no secret-like value is committed
const SECRET = crypto.randomBytes(18).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const idp = { issuer: '', claims: {}, userinfo: {}, last: null, codes: new Map() };
function idToken(extra) {
  const t = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' });
  const body = b64({ iss: idp.issuer, aud: CLIENT, sub: 'sub-1', iat: t, exp: t + 300, ...extra });
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}
const server = http.createServer((req, res) => {
  const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.endsWith('/.well-known/openid-configuration')) {
    return json({ issuer: idp.issuer, authorization_endpoint: `${idp.issuer}/auth`, token_endpoint: `${idp.issuer}/token`, jwks_uri: `${idp.issuer}/certs`,
      userinfo_endpoint: `${idp.issuer}/userinfo`, end_session_endpoint: `${idp.issuer}/logout`,
      response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
  }
  if (req.url.endsWith('/certs')) return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
  if (req.url.endsWith('/userinfo')) {
    if (req.headers.authorization !== 'Bearer access-1') return json({ error: 'invalid_token' }, 401);
    return json({ sub: 'sub-1', ...idp.userinfo });
  }
  if (req.url.endsWith('/token') && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const p = new URLSearchParams(raw);
      idp.last = Object.fromEntries(p);
      const want = idp.codes.get(p.get('code'));
      const pkce = want && crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === want.challenge;
      if (!pkce || p.get('client_secret') !== SECRET) return json({ error: 'invalid_grant' }, 400);
      json({ token_type: 'Bearer', access_token: 'access-1', expires_in: 300, id_token: idToken({ nonce: want.nonce, ...idp.claims }) });
    });
    return undefined;
  }
  return json({ error: 'not_found' }, 404);
});

function fakeRes() {
  return { cookies: [], location: null, append(k, v) { if (k === 'Set-Cookie') this.cookies.push(v); }, redirect(u) { this.location = u; } };
}
const cookieHeader = (res) => res.cookies.map((c) => c.split(';')[0]).join('; ');
async function signIn() {
  const res = fakeRes();
  await auth.oidcStart({ headers: {}, secure: true }, res);
  const url = new URL(res.location);
  const code = crypto.randomBytes(8).toString('hex');
  idp.codes.set(code, { challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce') });
  const r2 = fakeRes();
  const u = await auth.oidcCallback({ headers: { cookie: cookieHeader(res) }, secure: true, originalUrl: `/api/v1/auth/callback?${new URLSearchParams({ code, state: url.searchParams.get('state') })}` }, r2);
  return { u, url };
}

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  idp.issuer = `http://127.0.0.1:${server.address().port}/realms/photobox`;
});
test.after(() => server.close());

test('without configuration sign-in is not ready, and a fresh install shows it as "not set up"', () => {
  assert.strictEqual(oidcSettings.effective().ready, false);
  const login = features.list().find((x) => x.id === 'login');
  assert.deepStrictEqual([login.on, login.ready, login.locked], [true, false, '']);
});

test('settings are validated: https only, no credentials, a GUID as tenant, openid always in the scopes', () => {
  assert.throws(() => oidcSettings.save({ provider: 'oidc', issuer: 'http://id.example.org' }), /https/);
  assert.throws(() => oidcSettings.save({ issuer: 'https://user:pw@id.example.org' }), /without credentials/);
  assert.throws(() => oidcSettings.save({ issuer: 'https://id.example.org/?x=1' }), /without credentials/);
  assert.throws(() => oidcSettings.save({ provider: 'saml' }), /Unknown/);
  assert.throws(() => oidcSettings.save({ tenantId: 'contoso' }), /GUID/);
  assert.throws(() => oidcSettings.save({ adminRole: '' }), /admin role/);
  const v = oidcSettings.save({ provider: 'oidc', issuer: 'https://id.example.org/realms/x/.well-known/openid-configuration', scopes: 'profile email groups' });
  assert.strictEqual(v.issuer, 'https://id.example.org/realms/x');
  assert.strictEqual(v.scopes, 'openid profile email groups');
});

test('confidential client: the secret is stored encrypted and never shown', async () => {
  const v = oidcSettings.save({ provider: 'oidc', issuer: idp.issuer, clientId: CLIENT, clientSecret: SECRET, roleClaim: 'groups', adminRole: 'photobox-admin', helperRole: 'photobox-helper', label: 'Keycloak' });
  assert.deepStrictEqual([v.ready, v.secretSet, v.provider, v.label], [true, true, 'oidc', 'Keycloak']);
  assert.ok(!JSON.stringify(v).includes(SECRET));
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'oidc'").get().value;
  assert.ok(!stored.includes(SECRET));
  assert.ok(!JSON.stringify(settings.publicView()).includes(SECRET));
  // Saving without a secret keeps it
  oidcSettings.save({ label: 'Keycloak', clientSecret: '' });
  assert.strictEqual(oidcSettings.effective().clientSecret, SECRET);
  const t = await auth.oidcTest();
  assert.deepStrictEqual([t.ok, t.issuer, t.endSession], [true, idp.issuer, true]);
});

test('sign-in with the role from the groups claim, secret and verifier in the token request', async () => {
  idp.claims = { groups: ['family', 'photobox-admin'], preferred_username: 'ada', name: 'Ada Lovelace' };
  const { u, url } = await signIn();
  assert.deepStrictEqual(u, { user: 'ada', role: 'admin' });
  assert.strictEqual(url.origin + url.pathname, `${idp.issuer}/auth`);
  assert.strictEqual(url.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(idp.last.client_secret, SECRET);
  assert.ok(idp.last.code_verifier.length >= 43);
  assert.strictEqual(db.prepare("SELECT role FROM sessions WHERE user = 'ada'").get().role, 'admin');
});

test('roles from a nested claim, from a string, and from userinfo when the ID token has none', async () => {
  oidcSettings.save({ roleClaim: 'realm_access.roles' });
  idp.claims = { realm_access: { roles: ['photobox-helper'] }, preferred_username: 'hel' };
  assert.strictEqual((await signIn()).u.role, 'helfer');
  oidcSettings.save({ roleClaim: 'groups' });
  idp.claims = { groups: 'x photobox-admin', preferred_username: 'str' };
  assert.strictEqual((await signIn()).u.role, 'admin');
  idp.claims = { preferred_username: 'ui' };
  idp.userinfo = { groups: ['photobox-helper'] };
  assert.strictEqual((await signIn()).u.role, 'helfer');
  idp.userinfo = {};
  idp.claims = { groups: ['other'], preferred_username: 'nobody' };
  await assert.rejects(signIn(), (e) => e.public && /no Photobox role/.test(e.message) && e.user === 'nobody');
  // A path never reaches into the prototype
  oidcSettings.save({ roleClaim: '__proto__.toString' });
  idp.claims = { preferred_username: 'proto' };
  await assert.rejects(signIn(), /no Photobox role/);
  oidcSettings.save({ roleClaim: 'groups' });
});

test('sign-out goes to the end_session_endpoint of the provider', async () => {
  const u = new URL(await auth.logoutUrl());
  assert.strictEqual(u.origin + u.pathname, `${idp.issuer}/logout`);
  assert.strictEqual(u.searchParams.get('post_logout_redirect_uri'), 'https://photobox.example.org/');
  assert.strictEqual(u.searchParams.get('client_id'), CLIENT);
});

test('switching sign-in off is refused while no emergency admin exists', async () => {
  assert.throws(() => oidcSettings.save({ enabled: false }), /emergency admin/);
  await assert.rejects(features.set('login', false), /emergency admin/);
  assert.throws(() => oidcSettings.save({ clientId: '' }), /emergency admin/);
  assert.strictEqual(oidcSettings.effective().ready, true, 'unchanged');
  cfg.emergencyAdmin.enabled = true;
  cfg.emergencyAdmin.passwordHash = 'scrypt$00$00';
  try {
    const item = await features.set('login', false);
    assert.strictEqual(item.on, false);
    await assert.rejects(auth.oidcStart({ headers: {}, secure: true }, fakeRes()), /not set up/);
    assert.strictEqual(await auth.logoutUrl(), '/');
    await features.set('login', true);
  } finally { cfg.emergencyAdmin.enabled = false; cfg.emergencyAdmin.passwordHash = ''; }
});

test('claim values: arrays, strings and paths', () => {
  assert.deepStrictEqual(auth.claimValues({ a: ['x', 1, { y: 1 }] }, 'a'), ['x', '1']);
  assert.deepStrictEqual(auth.claimValues({ 'https://x.org/roles': 'a,b c' }, 'https://x.org/roles'), ['a', 'b', 'c']);
  assert.deepStrictEqual(auth.claimValues({ a: { b: { c: ['z'] } } }, 'a.b.c'), ['z']);
  assert.deepStrictEqual(auth.claimValues({}, 'constructor.name'), []);
});
