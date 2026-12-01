// Guest view on the guest's own phone: take/choose a photo, print, save, send by mail.
import { h, mount, icon, toast, legalLinks } from '../ui.js';
import { t, currentLanguage } from '../i18n.js';
import { get, post, put, patch, setToken, getToken, apiUrl, uploadPhoto, savedName, rememberName } from '../api.js';
import { applyUi } from '../theme.js';
import { createEditor } from '../layout.js';
import { shrinkFile, saveToDevice, suggestEmail, looksLikeEmail } from '../photo.js';

const MAIL_KEY = 'photobox-mail';
const NAME_MAX = 30;

const AUTO_KEY = 'photobox-name-auto';
const autoName = () => { try { return localStorage.getItem(AUTO_KEY) || ''; } catch { return ''; } };
const setAutoName = (v) => { try { localStorage.setItem(AUTO_KEY, v); } catch { /* private mode */ } };
let staffTried = false; // at most one attempt per page load, so nothing runs in circles

export default async function gast(root, { match, mode }) {
  // Joining via the QR code: #/p/K7Q4MZ
  if (mode === 'join') {
    mount(root, h('div', { class: 'mobile' }, h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), t('guest.connecting'))));
    try {
      const r = await post('/devices/join', { code: match[1], name: savedName() }, { noDevice: !getToken() });
      if (r.token) setToken(r.token);
      history.replaceState(null, '', '#/gast');
      return gast(root, {});
    } catch (e) {
      // The code must not stay in the address bar and history, even after a failed attempt
      history.replaceState(null, '', '#/');
      return mount(root, closed(e.message));
    }
  }

  let info;
  try { info = await get('/info'); } catch (e) { return mount(root, closed(e.message)); }
  if ((!info.device || info.device.kind !== 'gast') && info.user && !staffTried) {
    // Signed in (admin or helper): this device needs no code while the sign-in is valid
    staffTried = true;
    try {
      const r = await post('/devices/join', { name: savedName() }, { noDevice: true });
      if (r.token) setToken(r.token);
      return gast(root, {});
    } catch (e) { return mount(root, closed(e.message)); }
  }
  if (!info.device || info.device.kind !== 'gast') return mount(root, closed(t('guest.scanToStart')));
  staffTried = false;
  if (info.device.blocked) return mount(root, closed(t('guest.blocked')));
  if (!info.party || !info.party.open) return mount(root, closed(t('guest.closed')));
  if (info.ui) applyUi(info.ui);
  let nick = info.device.nick || '';
  // Signed in and no name yet: fill in the first name from the sign-in once. Whoever deletes it doesn't get it back.
  const given = (info.user && info.user.given) || '';
  if (given && autoName() !== given) {
    if (!nick && !savedName()) { try { nick = (await put('/devices/me/name', { name: given })).nick || ''; } catch { /* then without a name */ } }
    setAutoName(given);
  }
  rememberName(nick || savedName());

  let printsUsed = info.device.printsUsed;
  const limits = info.limits;
  let pollTimer = null;
  const staff = !!info.device.staff; // signed-in admin or helper: no limits
  const left = () => (staff ? limits.maxCopies : Math.max(0, limits.guestPrintLimit - printsUsed));

  // ---------- Start screen ----------
  function startScreen() {
    const cam = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'sr-only', id: 'cam', onchange: onFile });
    const gal = h('input', { type: 'file', accept: 'image/*', class: 'sr-only', id: 'gal', onchange: onFile });
    const l = left();
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'center', style: { paddingTop: '6vh' } },
        h('div', { class: 'app-icon' }, icon('camera', 34)),
        h('h1', { style: { fontSize: '28px', fontWeight: 800 } }, t('app.name')),
        h('div', { class: 'muted' }, `${info.party.name} · ${info.party.dateLabel}`)),
      h('div', { class: 'grow' }),
      h('label', { class: 'btn btn-primary btn-lg', for: 'cam' }, icon('camera', 28), t('guest.takePhoto')), cam,
      h('label', { class: 'btn btn-ghost btn-lg', for: 'gal', style: { fontSize: '18px', fontWeight: 700 } }, icon('image', 24), t('guest.fromGallery')), gal,
      staff ? null : h('div', { class: 'row', style: { justifyContent: 'center', color: 'var(--muted)', fontSize: '15px' } },
        h('span', { class: 'dots', 'aria-hidden': 'true' }, Array.from({ length: limits.guestPrintLimit }, (_, i) => h('span', { class: i < l ? 'on' : '' }))),
        t('guest.printsLeft', { n: l, max: limits.guestPrintLimit })),
      nameField(),
      legalLinks()));
  }

  // Optional name: one field, not a separate step. Saved when leaving the field or with "Done".
  function nameField() {
    // No explanation text: the line below the field only appears briefly as feedback after saving
    const note = h('div', { class: 'nick-note', 'aria-live': 'polite' });
    const input = h('input', { class: 'input', id: 'nick', value: nick, maxlength: NAME_MAX, placeholder: t('guest.namePlaceholder'), 'aria-label': t('guest.namePlaceholder'),
      autocomplete: 'given-name', autocapitalize: 'words', enterkeyhint: 'done', spellcheck: 'false' });
    let busy = false;
    async function save() {
      const want = input.value.trim();
      if (busy || want === nick) return;
      busy = true;
      try {
        const r = await put('/devices/me/name', { name: want });
        nick = r.nick || '';
        input.value = nick;
        rememberName(nick);
        note.textContent = nick ? t('guest.nameSaved') : t('guest.nameRemoved');
      } catch (e) { note.textContent = e.message; }
      busy = false;
    }
    input.addEventListener('change', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    return h('div', { class: 'nick' }, h('div', { class: 'nick-row' }, input), note);
  }

  async function onFile(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    uploading();
    let blob;
    try { blob = await shrinkFile(f); } catch (ex) { toast(ex.message, true); startScreen(); return; }
    upload(blob);
  }

  function uploading() {
    mount(root, h('div', { class: 'mobile' }, h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), t('guest.uploading'))));
  }

  async function upload(blob) {
    uploading();
    try {
      photoScreen(await uploadPhoto(blob));
    } catch (ex) { uploadFailed(blob, ex); }
  }

  // Upload failed: the message stays, the photo is not lost.
  function uploadFailed(blob, err) {
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'center', role: 'alert', style: { marginTop: '22vh' } },
        h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, t('guest.uploadFailed')),
        h('p', { class: 'muted' }, err.message)),
      h('div', { class: 'grow' }),
      h('button', { class: 'btn btn-primary btn-lg', onclick: () => upload(blob) }, icon('again', 24), t('guest.retry')),
      h('button', { class: 'btn btn-ghost btn-lg', style: { fontSize: '18px', fontWeight: 700 }, onclick: startScreen }, t('guest.otherPhoto'))));
  }

  // ---------- Design, format and crop ----------
  function editScreen(photo) {
    clearTimeout(pollTimer);
    const editor = createEditor(info, photo, {
      onSave: async (l) => {
        try {
          const fresh = await patch(`/photos/${photo.id}/layout`, l);
          editor.stop();
          photoScreen(fresh);
        } catch (e) { toast(e.message, true); }
      },
      onCancel: () => { editor.stop(); photoScreen(photo); },
    });
    mount(root, h('div', { class: 'mobile mobile-edit' }, editor.el));
  }

  // ---------- Photo: print, save, mail ----------
  function photoScreen(photo, statusText) {
    let copies = 1;
    const seg = h('div', { role: 'group', 'aria-label': t('guest.copies'), style: { display: 'grid', gridTemplateColumns: `repeat(${limits.maxCopies}, minmax(0,1fr))`, gap: '12px' } });
    const printBtn = h('button', { class: 'btn btn-primary btn-lg', onclick: () => doPrint(photo, copies) }, icon('print', 24), t('guest.printNow'));
    const status = h('div', { 'aria-live': 'polite' });
    function renderSeg() {
      seg.replaceChildren(...Array.from({ length: limits.maxCopies }, (_, i) => {
        const n = i + 1;
        return h('button', {
          class: 'btn', 'aria-pressed': String(copies === n), disabled: n > left(),
          style: { border: `2px solid ${copies === n ? 'var(--accent)' : 'var(--border)'}`, background: copies === n ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: '18px', fontWeight: 800, minHeight: '56px', borderRadius: '16px' },
          onclick: () => { copies = n; renderSeg(); },
        }, t('guest.nPrints', { n }));
      }));
      printBtn.disabled = left() < copies || left() === 0;
    }
    renderSeg();
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'row', style: { justifyContent: 'space-between' } },
        h('button', { class: 'btn btn-ghost', 'aria-label': t('common.back'), onclick: () => { clearTimeout(pollTimer); startScreen(); } }, icon('back', 20)),
        h('div', { style: { fontWeight: 700, fontSize: '17px' } }, t('guest.yourPrint')),
        h('div', { style: { width: '44px' } })),
      h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: t('guest.previewAlt') })),
      info.print === false ? null : left() > 0 ? [seg, printBtn] : h('div', { class: 'status-card' }, t('guest.quotaUsed')),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: '12px' } },
        h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, onclick: () => save(photo) }, icon('download', 20), t('guest.save')),
        h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, disabled: !info.mail, onclick: () => mailSheet(photo) }, icon('mail', 20), t('guest.byMail'))),
      h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, onclick: () => editScreen(photo) }, icon('image', 20), t('guest.adjust')),
      status,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn btn-ghost', onclick: () => { clearTimeout(pollTimer); startScreen(); } }, icon('camera', 20), t('guest.another')),
      h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, t('guest.saveHint'))));
    if (statusText) showStatus(status, statusText);
    photoScreen.status = status;
  }

  function showStatus(el, text, spinning) {
    el.replaceChildren(h('div', { class: 'status-card' }, spinning ? h('div', { class: 'spinner' }) : icon('check', 28, 'var(--ok)'), h('div', null, text)));
  }

  async function doPrint(photo, copies) {
    try {
      const r = await post(`/photos/${photo.id}/print`, { copies });
      printsUsed += copies;
      photoScreen(photo);
      poll(r.jobId);
    } catch (e) { toast(e.message, true); }
  }

  function poll(jobId) {
    const el = photoScreen.status;
    get(`/print-jobs/${jobId}`).then((j) => {
      if (j.status === 'fertig') return showStatus(el, t('guest.printDone'));
      if (j.status === 'fehler') return el.replaceChildren(h('div', { class: 'status-card' }, t('guest.printError')));
      if (j.status === 'abgebrochen') return el.replaceChildren(h('div', { class: 'status-card' }, t('guest.printCancelled')));
      const txt = j.problem ? t('guest.printerNeedsHelp') : j.status === 'freigabe' ? t('guest.waitingApproval')
        : j.position > 0 ? t('guest.inQueue', { pos: j.position + 1 }) : t('guest.printing');
      showStatus(el, txt, true);
      pollTimer = setTimeout(() => poll(jobId), 3000);
    }).catch(() => { pollTimer = setTimeout(() => poll(jobId), 6000); });
  }

  async function save(photo) {
    try {
      const fresh = await get(`/photos/${photo.id}`);
      const r = await saveToDevice(apiUrl(fresh.downloadUrl), `photobox-${String(photo.no).padStart(4, '0')}.jpg`);
      if (r === 'downloaded') toast(t('foto.downloaded'));
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Mail input ----------
  function mailSheet(photo) {
    let remembered = '';
    try { remembered = localStorage.getItem(MAIL_KEY) || ''; } catch { /* ignore */ }
    const inputs = [];
    const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
    const hint = h('div', { 'aria-live': 'polite' });
    const err = h('div', { class: 'err', role: 'alert' });
    const remember = h('input', { type: 'checkbox', checked: !!remembered });
    let active = null;

    function addInput(value = '') {
      const inp = h('input', { class: 'input email-big', type: 'email', inputmode: 'email', autocomplete: inputs.length ? 'off' : 'email', autocapitalize: 'off', spellcheck: 'false', placeholder: t('guest.mailPlaceholder'), value, 'aria-label': t('guest.mailAddressN', { n: inputs.length + 1 }) });
      inp.addEventListener('focus', () => { active = inp; });
      inp.addEventListener('input', check);
      inputs.push(inp);
      list.appendChild(inp);
      active = inp;
      addBtn.hidden = inputs.length >= limits.maxRecipients;
      return inp;
    }
    function check() {
      hint.replaceChildren();
      const v = (active || inputs[0]).value;
      const s = suggestEmail(v);
      if (s) hint.appendChild(h('div', { class: 'row small' }, h('span', { style: { color: 'var(--warn)', fontWeight: 600 } }, t('guest.didYouMean')),
        h('button', { class: 'chip suggest', onclick: () => { active.value = s; check(); } }, s), '?'));
    }
    function addDomain(d) {
      const inp = active || inputs[0];
      inp.value = inp.value.split('@')[0] + d;
      inp.focus();
      check();
    }
    const addBtn = h('button', { class: 'chip', style: { border: '1px dashed var(--border)', background: 'transparent' }, onclick: () => addInput().focus() }, t('guest.addAddress'));

    const close = () => bg.remove();
    async function send() {
      err.textContent = '';
      const recipients = inputs.map((i) => i.value.trim()).filter(Boolean);
      if (!recipients.length) { err.textContent = t('guest.enterMail'); return; }
      const bad = recipients.find((x) => !looksLikeEmail(x));
      if (bad) { err.textContent = t('guest.badMail', { mail: bad }); return; }
      try {
        sendBtn.disabled = true;
        const r = await post(`/photos/${photo.id}/mail`, { recipients, lang: currentLanguage() });
        try { if (remember.checked) localStorage.setItem(MAIL_KEY, recipients[0]); else localStorage.removeItem(MAIL_KEY); } catch { /* ignore */ }
        close();
        showStatus(photoScreen.status, t('guest.mailSent', { to: r.masked.join(', ') }));
      } catch (e) { err.textContent = e.message; sendBtn.disabled = false; }
    }
    const sendBtn = h('button', { class: 'btn btn-primary btn-lg', onclick: send }, t('guest.send'));

    const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) close(); } },
      h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('guest.sendByMail') },
        h('div', { class: 'grip', 'aria-hidden': 'true' }),
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('h2', { style: { fontSize: '22px', fontWeight: 800 } }, t('guest.sendByMail')),
          h('button', { class: 'btn btn-ghost', 'aria-label': t('common.close'), onclick: close }, icon('close', 18))),
        h('div', { class: 'field', style: { color: 'var(--muted)', fontSize: '14px', fontWeight: 600 } }, t('guest.yourMail')),
        list, hint,
        h('div', { class: 'hscroll', role: 'group', 'aria-label': t('guest.addDomain') },
          t('guest.domainChips').split(',').map((d) => d.trim()).filter(Boolean).map((d) => h('button', { class: 'chip', onclick: () => addDomain(d) }, d))),
        addBtn,
        h('label', { class: 'check', style: { color: 'var(--muted)' } }, remember, h('span', null, t('guest.rememberMail'))),
        sendBtn, err,
        h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, t('guest.mailFootnote', { max: limits.maxRecipients }))));
    document.body.appendChild(bg);
    addInput(remembered).focus();
  }

  startScreen();
  return () => clearTimeout(pollTimer);
}

function closed(text) {
  return h('div', { class: 'mobile' },
    h('div', { class: 'center', style: { marginTop: '20vh' } },
      h('div', { class: 'app-icon' }, icon('camera', 34)),
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, t('app.name')),
      h('p', { class: 'muted', style: { maxWidth: '320px' } }, text),
      h('a', { class: 'btn btn-ghost', href: '#/', style: { marginTop: '12px' } }, t('guest.enterCode'))),
    h('div', { class: 'grow' }),
    legalLinks());
}
