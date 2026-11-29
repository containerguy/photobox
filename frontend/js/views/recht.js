// Impressum und Datenschutzerklärung. Der Text kommt aus den Einstellungen und wird nur als Text eingesetzt (kein HTML).
import { h, mount, logo } from '../ui.js';
import { get } from '../api.js';
import { applyUi } from '../theme.js';

const PAGES = { impressum: 'Impressum', datenschutz: 'Datenschutz' };

// Einfacher Text: Leerzeile trennt Absätze, „# “ am Zeilenanfang ist eine Überschrift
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
  try { data = await get('/legal'); } catch { failed = true; }
  get('/info').then((info) => { if (info && info.ui) applyUi(info.ui); }).catch(() => {});
  const text = data ? data[page] : '';
  const body = failed ? [h('h1', null, PAGES[page]), h('p', { class: 'muted' }, 'Der Text konnte gerade nicht geladen werden. Bitte später noch einmal versuchen.')]
    : text ? textBlocks(text)
      : [h('h1', null, PAGES[page]), h('p', { class: 'muted' }, 'Hier ist noch nichts eingetragen.')];
  if (text && !body.some((el) => el.tagName === 'H1')) body.unshift(h('h1', null, PAGES[page]));
  document.title = `${PAGES[page]} · Fotobox`;
  mount(root,
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-inner' },
        h('a', { class: 'brand', href: '#/' }, logo(), 'Fotobox'),
        h('a', { class: 'btn btn-sm', href: '#/', onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, 'Zurück'))),
    h('main', { class: 'page legal' }, h('article', { class: 'card legal-text' }, body),
      h('nav', { class: 'legal-links', 'aria-label': 'Rechtliches' }, Object.entries(PAGES).filter(([id]) => id !== page).map(([id, label]) => h('a', { href: `#/${id}` }, label)))));
  return () => { document.title = 'Fotobox'; };
}
