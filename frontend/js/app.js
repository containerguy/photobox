// Router of the web UI. One app, views depending on the role.
import './legacy.js';
import { toast } from './ui.js';
import { loadLanguage, t } from './i18n.js';
import { paint, applyUi } from './theme.js';
import { get } from './api.js';

const routes = [
  [/^\/?$/, () => import('./views/start.js')],
  [/^\/p\/([A-Za-z0-9-]+)$/, () => import('./views/gast.js'), 'join'],
  [/^\/gast$/, () => import('./views/gast.js')],
  [/^\/box$/, () => import('./views/box.js')],
  [/^\/setup$/, () => import('./views/setup.js')],
  [/^\/anmelden$/, () => import('./views/anmelden.js')],
  [/^\/foto\/([a-f0-9]{24})$/, () => import('./views/foto.js')],
  [/^\/admin(?:\/([a-z]+))?$/, () => import('./views/admin.js')],
  [/^\/(impressum|datenschutz)$/, () => import('./views/recht.js')],
];

let cleanup = null;

async function render() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query] = raw.split('?');
  const params = new URLSearchParams(query || '');
  const root = document.getElementById('app');
  for (const [re, load, mode] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
    paint();
    try {
      const mod = await load();
      cleanup = (await mod.default(root, { match: m, params, mode })) || null;
    } catch (e) {
      console.error(e);
      toast(t('app.loadFailed'), true);
    }
    window.scrollTo(0, 0);
    return;
  }
  location.hash = '#/';
}

window.addEventListener('hashchange', render);
// Load the language files first, so every view is built in the right language
loadLanguage().catch(() => {}).then(render);
// Look chosen by the admin. Until the answer arrives, the last remembered one applies.
get('/info').then((info) => { if (info && info.ui) applyUi(info.ui); }).catch(() => {});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
