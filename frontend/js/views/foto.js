// Download-Seite hinter dem QR-Code der Box: Foto ansehen und aufs Handy speichern.
import { h, mount, icon, toast, photoNo, legalLinks } from '../ui.js';
import { get, apiUrl } from '../api.js';
import { saveToDevice } from '../photo.js';

export default async function foto(root, { match, params }) {
  const wrap = (...c) => h('div', { class: 'mobile' }, ...c, h('div', { class: 'grow' }), legalLinks());
  mount(root, wrap(h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), 'Foto wird geladen …')));
  let photo;
  try {
    photo = await get(`/share/${match[1]}?exp=${encodeURIComponent(params.get('exp') || '')}&sig=${encodeURIComponent(params.get('sig') || '')}`, { noDevice: true });
  } catch (e) {
    return mount(root, wrap(h('div', { class: 'center', style: { marginTop: '20vh' } },
      h('div', { class: 'app-icon' }, icon('camera', 34)),
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, 'Schade'),
      h('p', { class: 'muted', style: { maxWidth: '320px' } }, e.message))));
  }
  const name = `fotobox-${String(photo.no).padStart(4, '0')}.jpg`;
  const btn = h('button', { class: 'btn btn-primary btn-lg', onclick: async () => {
    btn.disabled = true;
    try {
      const r = await saveToDevice(apiUrl(photo.downloadUrl), name);
      if (r === 'downloaded') toast('Foto heruntergeladen.');
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
  } }, icon('download', 24), 'Foto speichern');
  mount(root, wrap(
    h('div', { class: 'center', style: { paddingTop: '2vh' } },
      h('div', { class: 'app-icon' }, icon('camera', 34)),
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, `Dein Foto ${photoNo(photo.no)}`)),
    h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: 'Dein Foto aus der Fotobox' })),
    btn,
    h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, 'iPhone: im Teilen-Menü „Bild sichern“ wählen. Der Link gilt nur kurze Zeit, also am besten gleich speichern.')));
}
