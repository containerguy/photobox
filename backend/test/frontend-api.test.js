// The API client of the frontend: timeout for photo uploads and understandable messages in the UI language.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = {};
const fs = require('node:fs');
const FRONTEND = path.join(__dirname, '../../frontend');
const dict = (lang) => JSON.parse(fs.readFileSync(path.join(FRONTEND, 'i18n', `${lang}.json`), 'utf8'));
const i18n = () => import(pathToFileURL(path.join(FRONTEND, 'js/i18n.js')).href);
const load = async (lang = 'en') => {
  (await i18n()).useDictionary(lang, dict(lang), dict('en'));
  return import(pathToFileURL(path.join(FRONTEND, 'js/api.js')).href);
};
const withFetch = async (fn, run) => {
  const old = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await run(); } finally { globalThis.fetch = old; }
};
// fetch that never answers and only reacts to the abort
const hanging = (url, o) => new Promise((resolve, reject) => {
  o.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
});

test('a hanging call is aborted after the timeout with its own message', async () => {
  const { api } = await load();
  const t0 = Date.now();
  await withFetch(hanging, () => assert.rejects(
    api('POST', '/photos', new Blob(['x'], { type: 'image/jpeg' }), { timeout: 60, timeoutMessage: 'Upload is stuck.' }),
    (e) => e.code === 'timeout' && e.status === 0 && e.message === 'Upload is stuck.'));
  assert.ok(Date.now() - t0 < 2000);
});

test('the timeout also applies when only the response hangs', async () => {
  const { api } = await load();
  const slowBody = (url, o) => Promise.resolve({ ok: true, status: 200, json: () => hanging(url, o) });
  await withFetch(slowBody, () => assert.rejects(api('POST', '/photos', {}, { timeout: 60 }), (e) => e.code === 'timeout'));
});

test('uploadPhoto sets a 45 second timeout and returns the photo', async () => {
  const { uploadPhoto, UPLOAD_TIMEOUT_MS } = await load();
  assert.strictEqual(UPLOAD_TIMEOUT_MS, 45000);
  let seen;
  const ok = (url, o) => { seen = o; return Promise.resolve({ ok: true, status: 200, json: async () => ({ id: 'a1' }) }); };
  const photo = await withFetch(ok, () => uploadPhoto(new Blob(['x'], { type: 'image/jpeg' })));
  assert.strictEqual(photo.id, 'a1');
  assert.ok(seen.signal && !seen.signal.aborted);
  assert.strictEqual(seen.headers['Content-Type'], 'image/jpeg');
});

test('network errors and proxy responses get understandable messages', async () => {
  const { api } = await load('en');
  await withFetch(() => Promise.reject(new TypeError('failed')), () => assert.rejects(api('GET', '/info'), (e) => e.code === 'network' && /Wi-Fi/.test(e.message)));
  const html = (status) => () => Promise.resolve({ ok: false, status, json: () => Promise.reject(new Error('no JSON')) });
  await withFetch(html(502), () => assert.rejects(api('GET', '/info'), /reached/));
  await withFetch(html(413), () => assert.rejects(api('GET', '/info'), /too large/));
  await withFetch(html(418), () => assert.rejects(api('GET', '/info'), /Error 418/));
});

test('German UI: own messages and English server messages appear in German', async () => {
  const { api } = await load('de');
  await withFetch(() => Promise.reject(new TypeError('failed')), () => assert.rejects(api('GET', '/info'), (e) => /WLAN/.test(e.message)));
  const answer = (status, error) => () => Promise.resolve({ ok: false, status, json: async () => ({ error }) });
  await withFetch(answer(429, 'Too many requests. Please wait a moment.'), () => assert.rejects(api('GET', '/info'), /Zu viele Anfragen/));
  await withFetch(answer(400, 'Printer refuses the job: printer is busy'), () => assert.rejects(api('GET', '/info'), { message: 'Drucker lehnt den Auftrag ab: Drucker ist beschäftigt' }));
  await withFetch(answer(400, 'Something new'), () => assert.rejects(api('GET', '/info'), { message: 'Something new' }), 'unknown messages stay as they are');
});
