// API client: device token (guest/box) in localStorage, admin via session cookie.
import { t, serverText } from './i18n.js';

// FOTOBOX_CONFIG: config.js from before the rename. typeof check: theme.js (and so this file) is also loaded in the tests
const CONF = typeof window === 'undefined' ? null : window.PHOTOBOX_CONFIG || window.FOTOBOX_CONFIG;
const BASE = (CONF && CONF.apiBase) || '';
const KEY = 'photobox-geraet';

export const apiUrl = (path) => (path.startsWith('http') ? path : BASE + path);

export function getToken() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
export function setToken(t) {
  try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* private mode */ }
}

export class ApiError extends Error {
  // Server messages are English; serverText shows them in the UI language
  constructor(message, status, code) { super(serverText(message)); this.status = status; this.code = code; }
}

export async function api(method, path, body, opts = {}) {
  const headers = { 'X-Photobox': '1' };
  const token = getToken();
  if (token && !opts.noDevice) headers.Authorization = 'Device ' + token;
  let payload;
  if (body instanceof Blob) { payload = body; headers['Content-Type'] = body.type || 'image/jpeg'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  // Timeout: without it, a hanging upload (e.g. at the reverse proxy) would show "uploading" forever.
  const ctrl = opts.timeout && typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, opts.timeout) : null;
  const hangs = () => new ApiError(opts.timeoutMessage || t('api.noAnswer'), 0, 'timeout');
  try {
    let res;
    try {
      res = await fetch(apiUrl('/api/v1' + path), { method, headers, body: payload, credentials: 'include', signal: ctrl ? ctrl.signal : undefined });
    } catch {
      if (timedOut) throw hangs();
      throw new ApiError(t('api.network'), 0, 'network');
    }
    if (opts.raw) return res;
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (timedOut) throw hangs();
    if (!res.ok) throw new ApiError((data && data.error) || httpMessage(res.status), res.status, data && data.code);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Answers without JSON come from the reverse proxy, not from the Photobox.
function httpMessage(status) {
  if (status === 413) return t('api.tooLarge');
  if (status === 502 || status === 503 || status === 504) return t('api.unreachable');
  return t('api.httpError', { status });
}

export const UPLOAD_TIMEOUT_MS = 45_000;
// Upload a photo, with a timeout and its own message if the upload hangs.
export function uploadPhoto(blob, layout = {}) {
  const q = new URLSearchParams();
  if (layout.design) q.set('design', layout.design);
  if (layout.orientation) q.set('o', layout.orientation);
  if (layout.text) q.set('t', layout.text);
  const qs = q.toString();
  return api('POST', '/photos' + (qs ? '?' + qs : ''), blob, { timeout: UPLOAD_TIMEOUT_MS, timeoutMessage: t('api.uploadHangs') });
}

export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b === undefined ? {} : b, o);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

// A guest's optional name stays remembered on the phone, also for the next party
const NAME_KEY = 'photobox-name';
export const savedName = () => { try { return (localStorage.getItem(NAME_KEY) || '').slice(0, 30); } catch { return ''; } };
export const rememberName = (v) => { try { if (v) localStorage.setItem(NAME_KEY, v); else localStorage.removeItem(NAME_KEY); } catch { /* private mode */ } };
