// API-Client: Geräte-Token (Gast/Box) im localStorage, Admin per Session-Cookie.

const BASE = (window.FOTOBOX_CONFIG && window.FOTOBOX_CONFIG.apiBase) || '';
const KEY = 'fotobox-geraet';

export const apiUrl = (path) => (path.startsWith('http') ? path : BASE + path);

export function getToken() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
export function setToken(t) {
  try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* privater Modus */ }
}

export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

export async function api(method, path, body, opts = {}) {
  const headers = { 'X-Fotobox': '1' };
  const t = getToken();
  if (t && !opts.noDevice) headers.Authorization = 'Device ' + t;
  let payload;
  if (body instanceof Blob) { payload = body; headers['Content-Type'] = body.type || 'image/jpeg'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  // Zeitlimit: ohne bleibt ein hängender Upload (z. B. am Reverse Proxy) für immer auf "wird hochgeladen" stehen.
  const ctrl = opts.timeout && typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, opts.timeout) : null;
  const hangs = () => new ApiError(opts.timeoutMessage || 'Die Fotobox antwortet nicht. Bitte erneut versuchen.', 0, 'timeout');
  try {
    let res;
    try {
      res = await fetch(apiUrl('/api/v1' + path), { method, headers, body: payload, credentials: 'include', signal: ctrl ? ctrl.signal : undefined });
    } catch {
      if (timedOut) throw hangs();
      throw new ApiError('Keine Verbindung zur Fotobox. WLAN prüfen.', 0, 'network');
    }
    if (opts.raw) return res;
    let data = null;
    try { data = await res.json(); } catch { /* kein JSON */ }
    if (timedOut) throw hangs();
    if (!res.ok) throw new ApiError((data && data.error) || httpMessage(res.status), res.status, data && data.code);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Antworten ohne JSON kommen vom Reverse Proxy, nicht von der Fotobox.
function httpMessage(status) {
  if (status === 413) return 'Das Foto ist zu groß für die Verbindung zur Fotobox.';
  if (status === 502 || status === 503 || status === 504) return 'Die Fotobox ist gerade nicht erreichbar. Bitte erneut versuchen.';
  return `Fehler ${status}`;
}

export const UPLOAD_TIMEOUT_MS = 45_000;
// Foto hochladen, mit Zeitlimit und eigener Meldung, falls der Upload hängt.
export function uploadPhoto(blob, layout = {}) {
  const q = new URLSearchParams();
  if (layout.design) q.set('design', layout.design);
  if (layout.orientation) q.set('o', layout.orientation);
  if (layout.text) q.set('t', layout.text);
  const qs = q.toString();
  return api('POST', '/photos' + (qs ? '?' + qs : ''), blob, { timeout: UPLOAD_TIMEOUT_MS, timeoutMessage: 'Upload hängt, bitte erneut versuchen.' });
}

export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b === undefined ? {} : b, o);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

// Der freiwillige Name eines Gastes bleibt auf dem Handy gemerkt, auch für die nächste Party
const NAME_KEY = 'fotobox-name';
export const savedName = () => { try { return (localStorage.getItem(NAME_KEY) || '').slice(0, 30); } catch { return ''; } };
export const rememberName = (v) => { try { if (v) localStorage.setItem(NAME_KEY, v); else localStorage.removeItem(NAME_KEY); } catch { /* privater Modus */ } };
