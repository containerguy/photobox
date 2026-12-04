// Print layout: stage in print format with banner, choice of design and format, move and zoom the crop.
// The crop math is the same as in the backend (backend/src/images.js, cropRect).
import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { apiUrl } from './api.js';
import { currentUi } from './theme.js';

// l = version of the own logo: a new logo is not hidden by the browser cache of the preview
export const overlayUrl = (design, o, text = 'party') => {
  const l = currentUi().logo;
  return apiUrl(`/api/v1/designs/${encodeURIComponent(design)}/overlay.png?o=${o}&t=${text}${l ? '&l=' + l : ''}`);
};
// Text on the banner: the guest's wish only counts if the admin allows the choice
export const textMode = (info, want) => (info.layout.text.choice && ['party', 'datum'].includes(want) ? want : info.layout.text.default);
export const findDesign = (info, id) => info.layout.designs.find((d) => d.id === id) || info.layout.designs[0];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// Name of a banner design in the UI language; the name sent by the server is the fallback
export const designName = (d) => { const k = `design.${d.id}`; const v = t(k); return v === k ? d.name : v; };
export const groupName = (g) => { const k = `designGroup.${g}`; const v = t(k); return v === k ? g : v; };

// Stage: an area with the aspect ratio of the print. `photo` holds the picture (camera or photo), the banner lies on top.
export function createStage(info, state) {
  const photo = h('div', { class: 'stage-photo' });
  const overlay = h('img', { class: 'stage-overlay', alt: '', draggable: 'false' });
  const el = h('div', { class: 'stage' }, photo, overlay);
  function apply() {
    const d = findDesign(info, state.design);
    const size = info.layout.sizes[state.orientation];
    const r = d.rect[state.orientation];
    el.style.aspectRatio = `${size.w} / ${size.h}`;
    el.dataset.ratio = String(size.w / size.h);
    Object.assign(photo.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
    overlay.hidden = d.id === 'ohne';
    if (d.id !== 'ohne') overlay.src = overlayUrl(d.id, state.orientation, textMode(info, state.text));
  }
  apply();
  return { el, photo, apply, ratio: () => Number(el.dataset.ratio) };
}

// Fit the stage as large as possible into its frame (CSS alone can't do this everywhere with a fixed aspect ratio)
export function fitStage(stage, wrap) {
  const fit = () => {
    const w = wrap.clientWidth, hgt = wrap.clientHeight, r = stage.ratio();
    if (!w || !hgt) return;
    const width = Math.min(w, hgt * r);
    stage.el.style.width = `${Math.floor(width)}px`;
    stage.el.style.height = `${Math.floor(width / r)}px`;
  };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
  if (ro) ro.observe(wrap); else window.addEventListener('resize', fit);
  requestAnimationFrame(fit);
  return { fit, stop: () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', fit); } };
}

// Chooser: format (landscape/portrait) and designs as small previews
export function createChooser(info, state, onChange) {
  const el = h('div', { class: 'chooser' });
  function render() {
    const kids = [];
    const segs = [];
    if (info.layout.orientation === 'wahl') {
      segs.push(h('div', { class: 'fmt-seg', role: 'group', 'aria-label': t('layout.format') }, [['quer', t('layout.landscape')], ['hoch', t('layout.portrait')]].map(([o, text]) =>
        h('button', { class: 'fmt-btn', 'aria-pressed': String(state.orientation === o), onclick: () => { state.orientation = o; render(); onChange(); } },
          h('span', { class: `fmt fmt-${o}`, 'aria-hidden': 'true' }), text))));
    }
    if (info.layout.text.choice && state.design !== 'ohne') {
      const cur = textMode(info, state.text);
      segs.push(h('div', { class: 'fmt-seg', role: 'group', 'aria-label': t('layout.bannerText') }, [['party', t('layout.nameAndDate')], ['datum', t('layout.dateOnly')]].map(([m, text]) =>
        h('button', { class: 'fmt-btn', 'aria-pressed': String(cur === m), onclick: () => { state.text = m; render(); onChange(); } }, text))));
    }
    if (segs.length) kids.push(h('div', { class: 'seg-row' }, segs));
    if (info.layout.designs.length > 1) {
      kids.push(h('div', { class: 'design-strip', role: 'group', 'aria-label': t('layout.design') }, info.layout.designs.map((d) => {
        const size = info.layout.sizes[state.orientation];
        const r = d.rect[state.orientation];
        return h('button', { class: 'design', 'aria-pressed': String(state.design === d.id), onclick: () => { state.design = d.id; render(); onChange(); } },
          h('span', { class: 'design-thumb', style: { aspectRatio: `${size.w} / ${size.h}` } },
            h('span', { class: 'design-sample', style: { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` } }),
            d.id === 'ohne' ? null : h('img', { src: overlayUrl(d.id, state.orientation, textMode(info, state.text)), alt: '', loading: 'lazy' })),
          h('span', { class: 'design-name' }, designName(d)));
      })));
    }
    el.replaceChildren(...kids);
    el.hidden = !kids.length;
  }
  render();
  return { el, render };
}

// Move and zoom the photo inside the stage. crop = { cx, cy, zoom } as in the backend.
export function createCropper(stage, { url, width, height, crop, maxZoom, onChange }) {
  const img = h('img', { class: 'crop-img', src: url, alt: t('layout.yourPhoto'), draggable: 'false' });
  const c = { cx: crop.cx, cy: crop.cy, zoom: crop.zoom };
  const box = stage.photo;
  box.replaceChildren(img);
  box.classList.add('cropping');

  function layout() {
    const bw = box.clientWidth, bh = box.clientHeight;
    // Very old photos don't know their size: then the size of the loaded image applies
    if (!width || !height) { width = img.naturalWidth; height = img.naturalHeight; }
    if (!bw || !bh || !width || !height) return;
    const scale = Math.max(bw / width, bh / height) * c.zoom;
    const iw = width * scale, ih = height * scale;
    // Limit the center so that no empty border ever appears
    const hx = Math.min(0.5, bw / (2 * iw)), hy = Math.min(0.5, bh / (2 * ih));
    c.cx = clamp(c.cx, hx, 1 - hx);
    c.cy = clamp(c.cy, hy, 1 - hy);
    Object.assign(img.style, { width: `${iw}px`, height: `${ih}px`, left: `${bw / 2 - c.cx * iw}px`, top: `${bh / 2 - c.cy * ih}px` });
  }
  function setZoom(z) { c.zoom = clamp(z, 1, maxZoom); layout(); if (onChange) onChange(c); }

  // One finger moves, two fingers zoom
  const pointers = new Map();
  let pinch = null;
  const dist = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  function down(e) {
    e.preventDefault();
    try { box.setPointerCapture(e.pointerId); } catch { /* older browsers */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch = pointers.size === 2 ? { d: dist(), zoom: c.zoom } : null;
  }
  function move(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2 && pinch && pinch.d > 0) { setZoom(pinch.zoom * (dist() / pinch.d)); return; }
    if (pointers.size !== 1) return;
    c.cx -= dx / img.offsetWidth;
    c.cy -= dy / img.offsetHeight;
    layout();
    if (onChange) onChange(c);
  }
  function up(e) { pointers.delete(e.pointerId); pinch = null; }
  function wheel(e) { e.preventDefault(); setZoom(c.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); }
  box.addEventListener('pointerdown', down);
  box.addEventListener('pointermove', move);
  box.addEventListener('pointerup', up);
  box.addEventListener('pointercancel', up);
  box.addEventListener('wheel', wheel, { passive: false });
  img.addEventListener('load', layout);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null;
  if (ro) ro.observe(box);
  layout();

  return {
    get: () => ({ cx: c.cx, cy: c.cy, zoom: c.zoom }),
    setZoom,
    layout,
    reset() { c.cx = 0.5; c.cy = 0.5; c.zoom = 1; layout(); if (onChange) onChange(c); },
    stop() { if (ro) ro.disconnect(); },
  };
}

// Complete editor: stage with a movable photo, zoom slider, format and design.
// onSave receives { design, orientation, cx, cy, zoom } and may return a promise.
export function createEditor(info, photo, { onSave, onCancel }) {
  const state = { design: findDesign(info, photo.layout.design).id, orientation: photo.layout.orientation, text: textMode(info, photo.layout.text) };
  if (info.layout.orientation !== 'wahl') state.orientation = info.layout.orientation;
  const stage = createStage(info, state);
  const wrap = h('div', { class: 'stage-wrap' }, stage.el);
  const zoom = h('input', { type: 'range', min: '1', max: String(info.layout.maxZoom), step: '0.01', value: String(photo.layout.zoom), 'aria-label': t('layout.zoom'), class: 'zoom' });
  const cropper = createCropper(stage, {
    url: apiUrl(photo.sourceUrl), width: photo.width, height: photo.height, crop: photo.layout, maxZoom: info.layout.maxZoom,
    onChange: (c) => { zoom.value = String(c.zoom); },
  });
  zoom.addEventListener('input', () => cropper.setZoom(Number(zoom.value)));
  const fitter = fitStage(stage, wrap);
  const chooser = createChooser(info, state, () => { stage.apply(); fitter.fit(); requestAnimationFrame(cropper.layout); });
  const save = h('button', { class: 'btn btn-primary btn-lg', onclick: async () => {
    save.disabled = true;
    try { await onSave({ ...state, text: textMode(info, state.text), ...cropper.get() }); } finally { save.disabled = false; }
  } }, icon('check', 24), t('layout.apply'));
  const el = h('div', { class: 'editor' },
    h('div', { class: 'editor-main' }, wrap,
      h('div', { class: 'editor-hint' }, t('layout.hint'))),
    h('div', { class: 'editor-side' },
      h('div', { class: 'zoom-row' }, icon('image', 18), zoom, icon('image', 26)),
      chooser.el,
      h('div', { class: 'editor-actions' },
        save,
        h('button', { class: 'btn btn-ghost', onclick: () => { cropper.reset(); } }, t('layout.resetCrop')),
        h('button', { class: 'btn btn-ghost', onclick: onCancel }, t('common.cancel')))));
  return { el, stop() { fitter.stop(); cropper.stop(); } };
}
