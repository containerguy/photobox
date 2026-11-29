'use strict';
// Anmeldung über Entra ID mit openid-client 6: kompletter Ablauf gegen einen nachgebauten Anmeldedienst auf diesem Rechner.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'fotobox-test-client';
process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-oidc-'));
process.env.FOTOBOX_OIDC_TENANT = TENANT;
process.env.FOTOBOX_OIDC_CLIENT_ID = CLIENT;
process.env.FOTOBOX_PUBLIC_URL = 'https://fotobox.example.org';

const cfg = require('../src/config');
const { db } = require('../src/db');
const auth = require('../src/auth');

// ---------- Nachgebauter Anmeldedienst ----------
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
      // PKCE prüfen wie der echte Dienst: SHA-256 des Verifiers muss zur Challenge passen
      const ok = want && crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === want.challenge;
      if (!ok) return json({ error: 'invalid_grant' }, 400);
      json({ token_type: 'Bearer', access_token: 'zugriff', expires_in: 300, id_token: idToken({ nonce: want.nonce, ...idp.claims }) });
    });
    return undefined;
  }
  return json({ error: 'not_found' }, 404);
});

// ---------- Hilfen: Anfrage und Antwort wie bei Express ----------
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
  process.env.FOTOBOX_OIDC_ISSUER = idp.issuer;
});
test.after(() => server.close());

test('Start: Weiterleitung mit PKCE, state und nonce, ohne Secret', async () => {
  assert.strictEqual(cfg.oidc.ready, true);
  const { url, cookie } = await start();
  assert.strictEqual(url.origin + url.pathname, `${idp.issuer}/authorize`);
  const q = Object.fromEntries(url.searchParams);
  assert.strictEqual(q.client_id, CLIENT);
  assert.strictEqual(q.redirect_uri, 'https://fotobox.example.org/api/v1/auth/callback');
  assert.strictEqual(q.response_type, 'code');
  assert.strictEqual(q.code_challenge_method, 'S256');
  assert.strictEqual(q.scope, 'openid profile email');
  assert.ok(q.state && q.nonce && q.code_challenge);
  assert.match(cookie, /^fb_oidc=/);
});

test('Rückruf: Admin-Rolle ergibt eine Sitzung, Token-Abruf ohne Secret mit Verifier', async () => {
  idp.claims = { roles: [cfg.oidc.adminRole], preferred_username: 'admin@example.org', name: 'Ada Admin' };
  const s = await start();
  const { u, res } = await callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') });
  assert.deepStrictEqual(u, { user: 'admin@example.org', role: 'admin' });
  assert.strictEqual(idp.last.grant_type, 'authorization_code');
  assert.strictEqual(idp.last.client_id, CLIENT);
  assert.strictEqual(idp.last.redirect_uri, 'https://fotobox.example.org/api/v1/auth/callback');
  assert.ok(idp.last.code_verifier.length >= 43);
  assert.strictEqual(idp.last.client_secret, undefined);
  assert.ok(res.cookies.some((c) => c.startsWith('fb_oidc=;') && c.includes('Max-Age=0')), 'Anmelde-Cookie wird gelöscht');
  assert.strictEqual(db.prepare("SELECT role, name FROM sessions WHERE user = 'admin@example.org'").get().role, 'admin');
});

test('Rückruf: Helfer-Rolle, und ohne Rolle gibt es keine Sitzung', async () => {
  idp.claims = { roles: [cfg.oidc.helperRole], preferred_username: 'helfer@example.org' };
  let s = await start();
  assert.strictEqual((await callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') })).u.role, 'helfer');
  idp.claims = { roles: [], preferred_username: 'fremd@example.org' };
  s = await start();
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), (e) => e.public === true && /keine Fotobox-Rolle/.test(e.message) && e.user === 'fremd@example.org');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user = 'fremd@example.org'").get().n, 0);
});

test('Rückruf wird abgewiesen: falscher state, falsche nonce, fremder Mandant, fehlendes oder verändertes Cookie', async () => {
  idp.claims = { roles: [cfg.oidc.adminRole], preferred_username: 'admin@example.org' };
  let s = await start();
  await assert.rejects(callback(s.cookie, { code: s.code, state: 'falsch' }), (e) => !e.public);
  s = await start();
  idp.codes.get(s.code).nonce = 'andere-nonce';
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), (e) => !e.public);
  s = await start();
  idp.claims = { ...idp.claims, tid: '99999999-0000-0000-0000-000000000000' };
  await assert.rejects(callback(s.cookie, { code: s.code, state: s.url.searchParams.get('state') }), /richtigen Mandanten/);
  idp.claims = { roles: [cfg.oidc.adminRole], preferred_username: 'admin@example.org' };
  s = await start();
  await assert.rejects(callback('', { code: s.code, state: s.url.searchParams.get('state') }), /abgelaufen/);
  await assert.rejects(callback(s.cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), { code: s.code, state: s.url.searchParams.get('state') }), /abgelaufen/);
});
