// Download page behind the box's QR code: view the photo and save it to the phone.
import { h, mount, icon, toast, photoNo, legalLinks } from '../ui.js';
import { t } from '../i18n.js';
import { get, apiUrl } from '../api.js';
import { saveToDevice } from '../photo.js';

export default async function foto(root, { match, params }) {
  const wrap = (...c) => h('div', { class: 'mobile' }, ...c, h('div', { class: 'grow' }), legalLinks());
  mount(root, wrap(h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), t('foto.loading'))));
  let photo;
  try {
    photo = await get(`/share/${match[1]}?exp=${encodeURIComponent(params.get('exp') || '')}&sig=${encodeURIComponent(params.get('sig') || '')}`, { noDevice: true });
  } catch (e) {
    return mount(root, wrap(h('div', { class: 'center', style: { marginTop: '20vh' } },
      h('div', { class: 'app-icon' }, icon('camera', 34)),
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, t('foto.sorry')),
      h('p', { class: 'muted', style: { maxWidth: '320px' } }, e.message))));
  }
  const name = `photobox-${String(photo.no).padStart(4, '0')}.jpg`;
  const btn = h('button', { class: 'btn btn-primary btn-lg', onclick: async () => {
    btn.disabled = true;
    try {
      const r = await saveToDevice(apiUrl(photo.downloadUrl), name);
      if (r === 'downloaded') toast(t('foto.downloaded'));
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
  } }, icon('download', 24), t('foto.save'));
  mount(root, wrap(
    h('div', { class: 'center', style: { paddingTop: '2vh' } },
      h('div', { class: 'app-icon' }, icon('camera', 34)),
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, t('foto.title', { no: photoNo(photo.no) }))),
    h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: t('foto.alt') })),
    btn,
    h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, t('foto.hint'))));
}
