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
  let res;
  try {
    res = await fetch(apiUrl('/api/v1' + path), { method, headers, body: payload, credentials: 'include' });
  } catch {
    throw new ApiError('Keine Verbindung zur Fotobox. WLAN prüfen.', 0);
  }
  if (opts.raw) return res;
  let data = null;
  try { data = await res.json(); } catch { /* kein JSON */ }
  if (!res.ok) throw new ApiError((data && data.error) || `Fehler ${res.status}`, res.status, data && data.code);
  return data;
}

export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b === undefined ? {} : b, o);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
