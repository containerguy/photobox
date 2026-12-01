// Translations for the web UI.
// The texts live in language files under /i18n/<lang>.json (flat keys, `{name}` placeholders).
// English is the fallback for missing keys. The language comes from the user's choice (remembered on the
// device), otherwise from the browser settings.
//
// Adding a language: copy i18n/en.json to i18n/<code>.json, translate the values and add the code to LANGUAGES.

export const LANGUAGES = { de: 'Deutsch', en: 'English' };
export const FALLBACK = 'en';
const KEY = 'photobox-lang';

let lang = FALLBACK;
let dict = {};
let fallback = {};
let serverPatterns = [];

function stored() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

// Language to use: remembered choice, then the browser's preferred languages, then English
export function detectLanguage(preferred) {
  const choice = stored();
  if (choice && LANGUAGES[choice]) return choice;
  const list = preferred || (typeof navigator !== 'undefined' ? (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]) : []);
  for (const l of list) {
    const code = String(l || '').toLowerCase().split('-')[0];
    if (LANGUAGES[code]) return code;
  }
  return FALLBACK;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Load the language files. Without them t() still works and returns the keys.
export async function loadLanguage(code = detectLanguage()) {
  const want = LANGUAGES[code] ? code : FALLBACK;
  const [main, fb] = await Promise.all([
    fetchJson(`/i18n/${want}.json`).catch(() => null),
    want === FALLBACK ? null : fetchJson(`/i18n/${FALLBACK}.json`).catch(() => null),
  ]);
  useDictionary(main ? want : FALLBACK, main || fb || {}, fb || {});
  return lang;
}

// Set the dictionaries directly (used by loadLanguage and by tests)
export function useDictionary(code, main, fb = {}) {
  lang = code;
  dict = main || {};
  fallback = fb || {};
  // Messages from the server are English. The "server" section maps them to the UI language;
  // `{x}` stands for a variable part such as a number or a name.
  serverPatterns = Object.entries(dict.server || {}).map(([src, dst]) => {
    const names = [];
    const re = src.split(/(\{\w+\})/).map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (m) { names.push(m[1]); return '([\\s\\S]+?)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    return { re: new RegExp(`^${re}$`), names, dst };
  });
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang;
}

export const currentLanguage = () => lang;
// Locale for dates and numbers, e.g. "de-DE" or "en-GB"
export const locale = () => (typeof dict._locale === 'string' ? dict._locale : fallback._locale) || 'en-GB';

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? String(vars[k]) : m));

// Look up a text. A value can be an object with plural forms ({ "one": "…", "other": "…" }), chosen by vars.n.
export function t(key, vars) {
  let v = dict[key];
  if (v === undefined) v = fallback[key];
  if (v === undefined) return fill(key, vars);
  if (v && typeof v === 'object') {
    let form = 'other';
    try { form = new Intl.PluralRules(lang).select(Number(vars && vars.n)); } catch { /* old browser */ }
    v = v[form] !== undefined ? v[form] : v.other;
  }
  return fill(v, vars);
}

// Translate a message that came from the server. Unknown messages stay as they are.
export function serverText(message) {
  const msg = String(message || '');
  for (const p of serverPatterns) {
    const m = p.re.exec(msg);
    if (!m) continue;
    const vars = {};
    p.names.forEach((n, i) => { vars[n] = serverText(m[i + 1]); });
    return fill(p.dst, vars);
  }
  return msg;
}

// Switch the language: remember it on the device and reload, so every view is built in the new language
export function setLanguage(code) {
  if (!LANGUAGES[code]) return;
  try { localStorage.setItem(KEY, code); } catch { /* private mode */ }
  location.reload();
}
