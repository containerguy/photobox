// Kleine DOM-Helfer ohne Framework. Texte werden immer als Text eingefügt (kein innerHTML mit Daten).

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else if (k in el && k !== 'list' && k !== 'form' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function mount(root, ...children) {
  root.replaceChildren();
  append(root, children);
}

// Strich-Icons (inline SVG)
const PATHS = {
  camera: ['M4 8h3l2-3h6l2 3h3v11H4z', 'circle:12,13,3.5'],
  print: ['M7 9V3h10v6', 'rect:3,9,18,8,2', 'M7 14h10v7H7z'],
  mail: ['rect:3,5,18,14,2', 'M3 7l9 6 9-6'],
  again: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  qr: ['rect:3,3,7,7,0', 'rect:14,3,7,7,0', 'rect:3,14,7,7,0', 'M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3'],
  image: ['rect:3,4,18,16,2', 'circle:9,10,2', 'M21 16l-5-5-9 9'],
  back: ['M15 18l-6-6 6-6'],
  close: ['M6 6l12 12M18 6L6 18'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  shield: ['M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z', 'M9 12l2 2 4-4'],
  share: ['M12 3v12', 'M7 8l5-5 5 5', 'M5 13v7h14v-7'],
};
export function icon(name, size = 22, color = 'currentColor', width = 2) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', size); svg.setAttribute('height', size); svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', color); svg.setAttribute('stroke-width', width);
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  for (const p of PATHS[name] || []) {
    let el;
    if (p.startsWith('circle:')) { const [cx, cy, r] = p.slice(7).split(','); el = document.createElementNS(NS, 'circle'); el.setAttribute('cx', cx); el.setAttribute('cy', cy); el.setAttribute('r', r); }
    else if (p.startsWith('rect:')) { const [x, y, w, hh, rx] = p.slice(5).split(','); el = document.createElementNS(NS, 'rect'); el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('width', w); el.setAttribute('height', hh); el.setAttribute('rx', rx); }
    else { el = document.createElementNS(NS, 'path'); el.setAttribute('d', p); }
    svg.appendChild(el);
  }
  return svg;
}

export function logo(size = 36, iconSize = 20) {
  return h('div', { class: 'logo', style: { width: size + 'px', height: size + 'px' } }, icon('camera', iconSize, '#fff'));
}

let toastTimer;
// Kleine Fußzeile mit Impressum und Datenschutz
export function legalLinks(cls = '') {
  return h('nav', { class: 'legal-links' + (cls ? ' ' + cls : ''), 'aria-label': 'Rechtliches' }, h('a', { href: '#/impressum' }, 'Impressum'), h('a', { href: '#/datenschutz' }, 'Datenschutz'));
}

export function toast(text, isError = false) {
  let t = document.getElementById('toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.appendChild(t); }
  t.textContent = text;
  t.className = isError ? 'error' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

export function modal(title, body, actions) {
  return new Promise((resolve) => {
    const close = (v) => { bg.remove(); resolve(v); };
    const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(null); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', { style: { fontSize: '20px' } }, title),
        body,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          actions.map((a) => h('button', { class: 'btn ' + (a.class || 'btn-ghost'), onclick: () => close(a.value) }, a.label)))));
    document.body.appendChild(bg);
    const first = bg.querySelector('input, button');
    if (first) first.focus();
  });
}

export function confirmBox(text, okLabel = 'OK', danger = false) {
  return modal(text, null, [
    { label: 'Abbrechen', value: false },
    { label: okLabel, value: true, class: danger ? 'btn-danger' : 'btn-primary' },
  ]);
}

export const fmtTime = (ts) => new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export const fmtDateTime = (ts) => new Date(ts).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const photoNo = (n) => '#' + String(n).padStart(4, '0');
export function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'gerade eben';
  if (m < 60) return `vor ${m} Min.`;
  const hh = Math.round(m / 60);
  return hh < 24 ? `vor ${hh} Std.` : new Date(ts).toLocaleDateString('de-DE');
}
