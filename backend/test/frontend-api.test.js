// Der API-Client des Frontends: Zeitlimit beim Foto-Upload und verständliche Meldungen.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = {};
const load = () => import(pathToFileURL(path.join(__dirname, '../../frontend/js/api.js')).href);
const withFetch = async (fn, run) => {
  const old = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await run(); } finally { globalThis.fetch = old; }
};
// fetch, das nie antwortet und nur auf den Abbruch reagiert
const hanging = (url, o) => new Promise((resolve, reject) => {
  o.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
});

test('hängender Aufruf bricht nach dem Zeitlimit mit eigener Meldung ab', async () => {
  const { api } = await load();
  const t0 = Date.now();
  await withFetch(hanging, () => assert.rejects(
    api('POST', '/photos', new Blob(['x'], { type: 'image/jpeg' }), { timeout: 60, timeoutMessage: 'Upload hängt, bitte erneut versuchen.' }),
    (e) => e.code === 'timeout' && e.status === 0 && e.message === 'Upload hängt, bitte erneut versuchen.'));
  assert.ok(Date.now() - t0 < 2000);
});

test('Zeitlimit greift auch, wenn nur die Antwort hängt', async () => {
  const { api } = await load();
  const slowBody = (url, o) => Promise.resolve({ ok: true, status: 200, json: () => hanging(url, o) });
  await withFetch(slowBody, () => assert.rejects(api('POST', '/photos', {}, { timeout: 60 }), (e) => e.code === 'timeout'));
});

test('uploadPhoto setzt 45 Sekunden Zeitlimit und liefert das Foto', async () => {
  const { uploadPhoto, UPLOAD_TIMEOUT_MS } = await load();
  assert.strictEqual(UPLOAD_TIMEOUT_MS, 45000);
  let seen;
  const ok = (url, o) => { seen = o; return Promise.resolve({ ok: true, status: 200, json: async () => ({ id: 'a1' }) }); };
  const photo = await withFetch(ok, () => uploadPhoto(new Blob(['x'], { type: 'image/jpeg' })));
  assert.strictEqual(photo.id, 'a1');
  assert.ok(seen.signal && !seen.signal.aborted);
  assert.strictEqual(seen.headers['Content-Type'], 'image/jpeg');
});

test('Netzfehler und Antworten vom Proxy bekommen verständliche Meldungen', async () => {
  const { api } = await load();
  await withFetch(() => Promise.reject(new TypeError('failed')), () => assert.rejects(api('GET', '/info'), (e) => e.code === 'network' && /WLAN/.test(e.message)));
  const html = (status) => () => Promise.resolve({ ok: false, status, json: () => Promise.reject(new Error('kein JSON')) });
  await withFetch(html(502), () => assert.rejects(api('GET', '/info'), /nicht erreichbar/));
  await withFetch(html(413), () => assert.rejects(api('GET', '/info'), /zu groß/));
  await withFetch(html(418), () => assert.rejects(api('GET', '/info'), /Fehler 418/));
});
