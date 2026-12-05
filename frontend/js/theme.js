// Look of the UI. The admin picks a template under "Settings" and optionally a custom accent color.
// The template colors live in css/app.css (body.theme-dark, body.theme-light, body.ui-terminal).
// Names and descriptions of the templates are in the language files (theme.<id>.name / theme.<id>.text).
// The own logo (Settings → Look) replaces the camera symbol in the header, in every template.
import { apiUrl } from './api.js';

export const THEMES = [
  { id: 'standard', accent: '#E0457B', demo: ['#12161F', '#F6F7F9'] },
  { id: 'terminal', accent: '#2EE6A6', demo: ['#05090B', '#0B1216'] },
  { id: 'nacht', accent: '#E0457B', demo: ['#12161F', '#1B2230'] },
  { id: 'hell', accent: '#C8336A', demo: ['#F6F7F9', '#FFFFFF'] },
  { id: 'fankurve', accent: '#E32221', demo: ['#0B0B0C', '#161618'] },
];
export const ACCENTS = ['#E0457B', '#2EE6A6', '#38BDF8', '#F59E0B', '#A78BFA', '#EF4444'];

const KEY = 'photobox-ui';
const HEX = /^#[0-9a-f]{6}$/i;
const LOGO = /^[0-9a-f]{12}$/;

export function cleanUi(ui) {
  const theme = ui && THEMES.some((t) => t.id === ui.theme) ? ui.theme : 'standard';
  const accent = ui && typeof ui.accent === 'string' && HEX.test(ui.accent) ? ui.accent.toLowerCase() : '';
  const logo = ui && typeof ui.logo === 'string' && LOGO.test(ui.logo) ? ui.logo : '';
  return { theme, accent, logo };
}

// Dark or light colors for this page?
export function modeFor(path, theme) {
  if (theme === 'terminal' || theme === 'nacht' || theme === 'fankurve') return 'dark';
  if (theme === 'hell') return path === '/box' ? 'dark' : 'light';
  return path.startsWith('/admin') || path === '/' || path === '/anmelden' ? 'light' : 'dark';
}

// ---------- Color math for the custom accent color ----------
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => '#' + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function luminance(c) {
  const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Derive the related colors from an accent color so that text stays readable
export function accentVars(accent, mode) {
  const c = rgb(accent);
  const dark = mode === 'dark';
  // Text on the accent color: black or white, whichever is easier to read
  const onAccent = contrast(accent, '#000000') >= contrast(accent, '#ffffff') ? '#05090b' : '#ffffff';
  // Accent as text color: lighten (dark) or darken (light) until it is readable on the background
  const ground = dark ? '#1b2230' : '#ffffff';
  const target = dark ? [255, 255, 255] : [0, 0, 0];
  let text = accent;
  for (let t = 0.1; t <= 1 && contrast(text, ground) < 4.5; t += 0.1) text = toHex(mix(c, target, t));
  return {
    '--accent': accent,
    '--accent-text': onAccent,
    '--accent-dark': text,
    '--accent-soft': `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${dark ? 0.18 : 0.12})`,
  };
}

// ---------- Apply ----------
function stored() {
  try { return cleanUi(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { return cleanUi(null); }
}
let current = typeof localStorage === 'undefined' ? cleanUi(null) : stored();

const path = () => (location.hash.replace(/^#/, '') || '/').split('?')[0];

export function paint() {
  const body = document.body;
  const mode = modeFor(path(), current.theme);
  body.className = `theme-${mode} ui-${current.theme}` + (current.logo ? ' has-logo' : '');
  if (current.logo) body.style.setProperty('--logo', `url("${apiUrl(`/api/v1/logo.png?theme=${current.theme}&v=${current.logo}`)}")`);
  else body.style.removeProperty('--logo');
  const vars = current.accent ? accentVars(current.accent, mode) : null;
  for (const k of ['--accent', '--accent-text', '--accent-dark', '--accent-soft']) {
    if (vars) body.style.setProperty(k, vars[k]); else body.style.removeProperty(k);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(body).getPropertyValue('--bg').trim();
  if (meta && bg) meta.setAttribute('content', bg);
}

// Apply the look reported by the server (and remember it for next time, so nothing flashes)
export function applyUi(ui, { remember = true } = {}) {
  current = cleanUi(ui);
  if (remember) { try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* private mode */ } }
  paint();
}

export const currentUi = () => ({ ...current });
