'use strict';
// Sign-in via Entra ID with openid-client 6: complete flow against a simulated identity provider on this machine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'photobox-test-client';
process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-oidc-'));
process.env.PHOTOBOX_OIDC_TENANT = TENANT;
process.env.PHOTOBOX_OIDC_CLIENT_ID = CLIENT;
process.env.PHOTOBOX_PUBLIC_URL = 'https://photobox.example.org';

const cfg = require('../src/config');
const { db } = require('../src/db');
const auth = require('../src/auth');
const oidcSettings = require('../src/oidcsettings');
const eff = () => oidcSettings.effective();

// ---------- Simulated identity provider ----------
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const idp = { issuer: '', claims: {}, last: null, codes: new Map() };
function idToken(extra) {
  const t = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' });
  const body = b64({ iss: idp.issuer, aud: CLIENT, sub: 'sub-1', iat: t, exp: t + 300, tid: TENANT, ...extra });
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}
const server = http.createServer((req, res) => {
  const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.endsWith('/.well-known/openid-configuration')) {
    return json({ issuer: idp.issuer, authorization_endpoint: `${idp.issuer}/authorize`, token_endpoint: `${idp.issuer}/token`, jwks_uri: `${idp.issuer}/keys`,
      response_types_supported: ['code'], subject_types_supported: ['pairwise'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
  }
  if (req.url.endsWith('/keys')) return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
  if (req.url.endsWith('/token') && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const p = new URLSearchParams(raw);
      idp.last = Object.fromEntries(p);
      const want = idp.codes.get(p.get('code'));
      // Check PKCE like the real service: the SHA-256 of the verifier must match the challenge
      const ok = want && crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === want.challenge;
      if (!ok) return json({ error: 'invalid_grant' }, 400);
      json({ token_type: 'Bearer', access_token: 'zugriff', expires_in: 300, id_token: idToken({ nonce: want.nonce, ...idp.claims }) });
    });
    return undefined;
  }
  return json({ error: 'not_found' }, 404);
});

// ---------- Helpers: request and response as in Express ----------
function fakeRes() {
  return { cookies: [], location: null, append(k, v) { if (k === 'Set-Cookie') this.cookies.push(v); }, redirect(u) { this.location = u; } };
}
const cookieHeader = (res) => res.cookies.map((c) => c.split(';')[0]).join('; ');
async function start() {
  const res = fakeRes();
  await auth.oidcStart({ headers: {}, secure: true }, res);
  const url = new URL(res.location);
  const code = crypto.randomBytes(8).toString('hex');
  idp.codes.set(code, { challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce') });
  return { url, code, cookie: cookieHeader(res) };
}
const callback = (cookie, query) => {
  const res = fakeRes();
  return auth.oidcCallback({ headers: { cookie }, secure: true, originalUrl: `/api/v1/auth/callback?${new URLSearchParams(query)}` }, res).then((u) => ({ u, res }));
};

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  idp.issuer = `http://127.0.0.1:${server.address().port}/${TENANT}/v2.0`;
  cfg.oidcFixed.issuer = idp.issuer;
});
test.after(() => server.close());

test('Start: redirect with PKCE, state and nonce, without secret', async () => {
  assert.strictEqual(eff().ready, true);
  assert.strictEqual(eff().provider, 'entra', 'a tenant from the environment means Entra ID');
  const { url, cookie } = await start();
  assert.strictEqual(url.origin + url.pathname, `${idp.issuer}/authorize`);
  const q = Object.fromEntries(url.searchParams);
  assert.strictEqual(q.client_id, CLIENT);
  assert.strictEqual(q.redirect_uri, 'https://photobox.example.org/api/v1/auth/callback');
  assert.strictEqual(q.response_type, 'code');
  assert.strictEqual(q.code_challenge_method, 'S256');
  assert.strictEqual(q.scope, 'openid profile email');
  assert.ok(q.state && q.nonce && q.code_challenge);
  assert.match(cookie, /^fb_oidc=/);
});

test('Callback: admin role yields a session, token request without secret but with verifier', async () => {
  idp.claims = { roles: [eff().adminRole], preferred_username: 'admin@example.org', name: 'Ada Admin' };
  const s = await start();
  const { u, res } = await callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') });
  assert.deepStrictEqual(u, { user: 'admin@example.org', role: 'admin' });
  assert.strictEqual(idp.last.grant_type, 'authorization_code');
  assert.strictEqual(idp.last.client_id, CLIENT);
  assert.strictEqual(idp.last.redirect_uri, 'https://photobox.example.org/api/v1/auth/callback');
  assert.ok(idp.last.code_verifier.length >= 43);
  assert.strictEqual(idp.last.client_secret, undefined);
  assert.ok(res.cookies.some((c) => c.startsWith('fb_oidc=;') && c.includes('Max-Age=0')), 'the sign-in cookie is deleted');
  assert.strictEqual(db.prepare("SELECT role, name FROM sessions WHERE user = 'admin@example.org'").get().role, 'admin');
});

test('Callback: helper role, and without a role there is no session', async () => {
  idp.claims = { roles: [eff().helperRole], preferred_username: 'helfer@example.org' };
  let s = await start();
  assert.strictEqual((await callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') })).u.role, 'helfer');
  idp.claims = { roles: [], preferred_username: 'stranger@example.org' };
  s = await start();
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), (e) => e.public === true && /no Photobox role/.test(e.message) && e.user === 'stranger@example.org');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user = 'stranger@example.org'").get().n, 0);
});

test('Callback is refused: wrong state, wrong nonce, foreign tenant, missing or modified cookie', async () => {
  idp.claims = { roles: [eff().adminRole], preferred_username: 'admin@example.org' };
  let s = await start();
  await assert.rejects(callback(s.cookie, { code: s.code, state: 'falsch' }), (e) => !e.public);
  s = await start();
  idp.codes.get(s.code).nonce = 'andere-nonce';
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), (e) => !e.public);
  s = await start();
  idp.claims = { ...idp.claims, tid: '99999999-0000-0000-0000-000000000000' };
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), /right tenant/);
  idp.claims = { roles: [eff().adminRole], preferred_username: 'admin@example.org' };
  s = await start();
  await assert.rejects(callback('', { code: s.code, state: s.url.searchParams.get('state') }), /expired/);
  await assert.rejects(callback(s.cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), { code: s.code, state: s.url.searchParams.get('state') }), /expired/);
});
