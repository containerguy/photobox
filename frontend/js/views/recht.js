// Imprint and privacy policy. The text comes from the settings and is only inserted as text (no HTML).
import { h, mount, logo } from '../ui.js';
import { t, currentLanguage } from '../i18n.js';
import { get } from '../api.js';
import { applyUi } from '../theme.js';

const PAGES = { impressum: 'legal.imprint', datenschutz: 'legal.privacy' };
const title = (page) => t(PAGES[page]);

// Plain text: a blank line separates paragraphs, "# " at the start of a line is a heading
export function textBlocks(text) {
  const out = [];
  let first = true;
  for (const block of String(text || '').replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
    let para = [];
    const flush = () => { if (para.length) { out.push(h('p', null, para.flatMap((l, i) => (i ? [h('br'), l] : [l])))); para = []; } };
    for (const l of lines) {
      if (l.startsWith('# ')) { flush(); out.push(h(first ? 'h1' : 'h2', null, l.slice(2).trim())); first = false; } else para.push(l);
    }
    flush();
  }
  return out;
}

export default async function recht(root, { match }) {
  const page = match[1];
  let data = null;
  let failed = false;
  try { data = await get(`/legal?lang=${currentLanguage()}`); } catch { failed = true; }
  get('/info').then((info) => { if (info && info.ui) applyUi(info.ui); }).catch(() => {});
  const text = data ? data[page] : '';
  const body = failed ? [h('h1', null, title(page)), h('p', { class: 'muted' }, t('legal.loadFailed'))]
    : text ? textBlocks(text)
      : [h('h1', null, title(page)), h('p', { class: 'muted' }, t('legal.empty'))];
  if (text && !body.some((el) => el.tagName === 'H1')) body.unshift(h('h1', null, title(page)));
  document.title = `${title(page)} · ${t('app.name')}`;
  mount(root,
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-inner' },
        h('a', { class: 'brand', href: '#/' }, logo(), t('app.name')),
        h('a', { class: 'btn btn-sm', href: '#/', onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, t('common.back')))),
    h('main', { class: 'page legal' }, h('article', { class: 'card legal-text' }, body),
      h('nav', { class: 'legal-links', 'aria-label': t('legal.nav') }, Object.keys(PAGES).filter((id) => id !== page).map((id) => h('a', { href: `#/${id}` }, title(id))))));
  return () => { document.title = t('app.name'); };
}
