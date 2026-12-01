// Box view for the tablet: live picture, countdown, then print, mail, QR code to the phone.
import { h, mount, icon, toast, legalLinks } from '../ui.js';
import { t, currentLanguage } from '../i18n.js';
import { get, post, patch, setToken, apiUrl, uploadPhoto } from '../api.js';
import { applyUi } from '../theme.js';
import { createStage, fitStage, createChooser, createEditor, findDesign, textMode } from '../layout.js';
import { canvasToBlob, shrinkFile, suggestEmail, looksLikeEmail, UPLOAD_MAX_PX } from '../photo.js';

const COUNTDOWN = 3;
const IDLE_MS = 90_000; // back to the live picture without input

let staffTried = false; // at most one attempt per page load

export default async function box(root) {
  let info;
  try { info = await get('/info'); } catch (e) { mount(root, message(e.message)); return; }
  if (info.box === false) { mount(root, message(t('box.off'))); return; }
  if ((!info.device || info.device.kind !== 'box') && info.user && !staffTried) {
    // Signed in (admin or helper): this device becomes a box without a pairing code while the sign-in is valid
    staffTried = true;
    try {
      const r = await post('/devices/pair', {}, { noDevice: true });
      if (r.token) setToken(r.token);
      return box(root);
    } catch { /* then with a code */ }
  }
  if (!info.device || info.device.kind !== 'box') { pairScreen(root); return; }
  staffTried = false;
  if (info.device.blocked) { mount(root, message(t('box.blocked'))); return; }

  const limits = info.limits;
  let stream = null;
  let busy = false;
  let idleTimer = null;
  let pollTimer = null;
  let countTimer = null;
  let wakeLock = null;
  let screen = 'live';
  let keyHandler = null;

  const video = h('video', { autoplay: true, playsinline: true, muted: true });
  const flash = h('div', { class: 'flash' });
  const frame = h('div', { class: 'box' });
  mount(root, frame);

  // Chosen design and format. The live picture shows exactly the crop that ends up on the print.
  const look = { design: info.layout.defaultDesign, orientation: info.layout.defaultOrientation, text: info.layout.text.default };
  const liveStage = createStage(info, look);
  liveStage.photo.appendChild(video);
  const liveWrap = h('div', { class: 'stage-wrap' }, liveStage.el);
  const liveSide = h('div', { class: 'live-side' });
  const liveEl = h('div', { class: 'box-live' }, liveWrap, liveSide);
  const fitter = fitStage(liveStage, liveWrap);
  const chooser = createChooser(info, look, () => { liveStage.apply(); fitter.fit(); });
  const chooserPanel = h('div', { class: 'box-chooser', hidden: true },
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('b', null, t('box.designFormat')),
      h('button', { class: 'btn btn-ghost', onclick: () => showChooser(false) }, t('common.done'))),
    chooser.el);
  // The chooser pushes the live picture up so the banner stays visible while choosing
  function showChooser(on) {
    chooserPanel.hidden = !on;
    liveEl.classList.toggle('choosing', on);
    fitter.fit();
  }
  let editor = null;
  const canChoose = () => info.layout.designs.length > 1 || info.layout.orientation === 'wahl' || info.layout.text.choice;

  // The admin switched the box view off: camera off, neutral notice. Reloading is enough once it is back on.
  let off = false;
  function switchOff() {
    if (off) return;
    off = true;
    screen = 'aus';
    keyHandler = null;
    clearTimeout(idleTimer); clearTimeout(pollTimer); clearInterval(countTimer); clearInterval(watchTimer);
    if (editor) { editor.stop(); editor = null; }
    stopCamera();
    mount(root, message(t('box.off'), () => location.reload()));
  }
  const watchTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshLayout(); }, 60_000);

  // If the admin changed designs or format, the box picks that up at the next live picture
  function refreshLayout() {
    get('/info').then((i) => {
      if (i.box === false) { switchOff(); return; }
      if (i.ui) applyUi(i.ui);
      info.party = i.party; info.mail = i.mail; info.print = i.print;
      if (JSON.stringify(i.layout) === JSON.stringify(info.layout)) return;
      info.layout = i.layout;
      look.design = findDesign(info, look.design).id;
      if (info.layout.orientation !== 'wahl') look.orientation = info.layout.orientation;
      look.text = textMode(info, look.text);
      liveStage.apply(); fitter.fit(); chooser.render();
      if (screen === 'live') renderSide();
    }).catch(() => {});
  }

  async function keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not supported */ }
  }
  const onVisible = () => { if (document.visibilityState === 'visible') { keepAwake(); if (screen === 'live' && !stream) startCamera(); } };
  document.addEventListener('visibilitychange', onVisible);
  keepAwake();

  function resetIdle() {
    clearTimeout(idleTimer);
    if (screen !== 'live') idleTimer = setTimeout(live, IDLE_MS);
  }
  const onTouch = () => resetIdle();
  frame.addEventListener('pointerdown', onTouch);

  function onKey(e) {
    if (keyHandler) return keyHandler(e);
    if (screen === 'live' && (e.code === 'Space' || e.code === 'Enter')) { e.preventDefault(); shoot(); }
  }
  window.addEventListener('keydown', onKey);

  // ---------- Camera ----------
  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return cameraError(t('box.noCameraApi'));
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } } });
      video.srcObject = stream;
      await video.play().catch(() => {});
      if (screen === 'live') live();
    } catch (e) {
      cameraError(e && e.name === 'NotAllowedError' ? t('box.cameraDenied') : t('box.cameraFailed'));
    }
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach((tr) => tr.stop());
    stream = null;
  }
  function cameraError(text) {
    // Fallback: photo via the tablet's camera app
    const file = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'sr-only', id: 'boxfile', onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try { upload(await shrinkFile(f)); } catch (ex) { toast(ex.message, true); }
    } });
    frame.replaceChildren(h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
      icon('camera', 56),
      h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, t('box.cameraUnavailable')),
      h('p', { class: 'muted', style: { maxWidth: '520px', fontSize: '18px' } }, text),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { class: 'btn btn-primary btn-lg', onclick: startCamera }, t('box.tryAgain')),
        h('label', { class: 'btn btn-ghost btn-lg', for: 'boxfile' }, t('box.useCameraApp')), file)));
  }

  // ---------- Live picture ----------
  function live() {
    screen = 'live';
    busy = false;
    keyHandler = null;
    clearTimeout(idleTimer); clearTimeout(pollTimer); clearInterval(countTimer);
    if (editor) { editor.stop(); editor = null; }
    if (!stream) { startCamera(); return; }
    showChooser(false);
    liveEl.classList.remove('shooting');
    renderSide();
    frame.replaceChildren(liveEl, chooserPanel, flash);
    fitter.fit();
    video.play().catch(() => {});
    refreshLayout();
  }

  function renderSide() {
    liveSide.replaceChildren(
      h('div', { class: 'pill' }, info.party ? `${info.party.name} · ${info.party.dateLabel}` : t('app.name')),
      h('button', { class: 'btn btn-primary btn-xl', onclick: shoot }, icon('camera', 34), t('guest.takePhoto')),
      canChoose() ? h('button', { class: 'btn btn-ghost btn-lg', onclick: () => showChooser(chooserPanel.hidden) }, icon('image', 24), t('box.designFormat')) : null,
      h('div', { class: 'hint' }, t('box.liveHint', { n: COUNTDOWN })));
  }

  function shoot() {
    if (busy || screen !== 'live' || !stream) return;
    busy = true;
    let n = COUNTDOWN;
    const count = h('div', { class: 'count', 'aria-live': 'assertive' }, String(n));
    showChooser(false);
    liveEl.classList.add('shooting');
    frame.replaceChildren(liveEl, count, flash);
    countTimer = setInterval(() => {
      n -= 1;
      if (n > 0) { count.textContent = String(n); return; }
      clearInterval(countTimer);
      capture();
    }, 1000);
  }

  async function capture() {
    flash.classList.add('on');
    setTimeout(() => flash.classList.remove('on'), 120);
    try {
      const w = video.videoWidth, hh = video.videoHeight;
      if (!w || !hh) throw new Error(t('box.noImageYet'));
      const sc = Math.min(1, UPLOAD_MAX_PX / Math.max(w, hh));
      const c = document.createElement('canvas');
      c.width = Math.round(w * sc); c.height = Math.round(hh * sc);
      const ctx = c.getContext('2d');
      // Only the preview is mirrored. The photo is saved unmirrored so text on the print stays readable.
      ctx.drawImage(video, 0, 0, c.width, c.height);
      upload(await canvasToBlob(c));
    } catch (e) { toast(e.message, true); live(); }
  }

  async function upload(blob) {
    screen = 'upload';
    frame.replaceChildren(h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center' } }, h('div', { class: 'spinner' }), h('div', { style: { fontSize: '22px', fontWeight: 700 } }, t('box.developing'))));
    clearTimeout(idleTimer);
    try {
      const photo = await uploadPhoto(blob, look);
      if (screen === 'upload') result(photo);
    } catch (e) { if (e.code === 'box_off') switchOff(); else if (screen === 'upload') uploadFailed(blob, e); }
  }

  // Upload failed: the message stays, the photo is not lost.
  function uploadFailed(blob, err) {
    screen = 'uploadfehler';
    keyHandler = null;
    const big = { minHeight: '64px', borderRadius: '16px', fontSize: '18px', fontWeight: 700 };
    frame.replaceChildren(h('div', { class: 'box-screen', role: 'alert', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
      icon('again', 56),
      h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, t('guest.uploadFailed')),
      h('p', { class: 'muted', style: { maxWidth: '520px', fontSize: '18px' } }, err.message),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { class: 'btn btn-primary btn-lg', onclick: () => upload(blob) }, t('guest.retry')),
        h('button', { class: 'btn btn-ghost', style: big, onclick: live }, icon('camera', 24), t('box.newPhoto')))));
    resetIdle();
  }

  // ---------- Result ----------
  function result(photo, note) {
    screen = 'result';
    if (editor) { editor.stop(); editor = null; }
    keyHandler = null;
    clearTimeout(pollTimer);
    let copies = 1;
    const status = h('div', { 'aria-live': 'polite' });
    const seg = h('div', { role: 'group', 'aria-label': t('guest.copies'), style: { display: 'grid', gridTemplateColumns: `repeat(${limits.maxCopies}, minmax(0,1fr))`, gap: '10px' } });
    function renderSeg() {
      seg.replaceChildren(...Array.from({ length: limits.maxCopies }, (_, i) => {
        const n = i + 1;
        return h('button', { class: 'btn', 'aria-pressed': String(copies === n),
          style: { border: `2px solid ${copies === n ? 'var(--accent)' : 'var(--border)'}`, background: copies === n ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: '18px', fontWeight: 800, minHeight: '56px', borderRadius: '16px' },
          onclick: () => { copies = n; renderSeg(); } }, t('guest.nPrints', { n }));
      }));
    }
    renderSeg();
    const printBtn = h('button', { class: 'btn btn-primary btn-lg', onclick: async () => {
      printBtn.disabled = true;
      try {
        const r = await post(`/photos/${photo.id}/print`, { copies });
        poll(r.jobId, status);
      } catch (e) { toast(e.message, true); }
      setTimeout(() => { printBtn.disabled = false; }, 4000);
    } }, icon('print', 26), t('box.print'));
    const big = { minHeight: '64px', borderRadius: '16px', fontSize: '18px', fontWeight: 700 };
    frame.replaceChildren(h('div', { class: 'box-screen' },
      h('div', { class: 'left' },
        h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: t('box.previewAlt') })),
        h('div', { class: 'muted' }, t('box.thisIsYourPrint'))),
      h('div', { class: 'right' },
        info.print === false ? null : [seg, printBtn],
        h('button', { class: 'btn btn-ghost', style: big, disabled: !info.mail, onclick: () => mailScreen(photo) }, icon('mail', 24), t('guest.sendByMail')),
        h('button', { class: 'btn btn-ghost', style: big, onclick: () => qrScreen(photo) }, icon('qr', 24), t('box.toPhone')),
        h('button', { class: 'btn btn-ghost', style: big, onclick: () => editScreen(photo) }, icon('image', 24), t('box.designCrop')),
        status,
        h('button', { class: 'btn btn-ghost', style: { ...big, background: 'transparent', border: '2px solid var(--border)' }, onclick: live }, icon('again', 24), t('box.newPhoto')))));
    if (note) showStatus(status, note);
    resetIdle();
  }

  // ---------- Design, format and crop after taking the photo ----------
  function editScreen(photo) {
    screen = 'edit';
    keyHandler = null;
    clearTimeout(pollTimer);
    if (editor) editor.stop();
    editor = createEditor(info, photo, {
      onSave: async (l) => {
        try {
          const fresh = await patch(`/photos/${photo.id}/layout`, l);
          look.design = fresh.layout.design; look.orientation = fresh.layout.orientation; look.text = fresh.layout.text;
          liveStage.apply(); chooser.render();
          if (screen === 'edit') result(fresh);
        } catch (e) { toast(e.message, true); }
      },
      onCancel: () => result(photo),
    });
    frame.replaceChildren(h('div', { class: 'box-screen box-edit' }, editor.el));
    resetIdle();
  }

  function showStatus(el, text, spinning) {
    el.replaceChildren(h('div', { class: 'status-card', style: { background: 'var(--surface-2)' } }, spinning ? h('div', { class: 'spinner' }) : icon('check', 28, 'var(--ok)'), h('div', null, text)));
  }

  function poll(jobId, el) {
    get(`/print-jobs/${jobId}`).then((j) => {
      if (!el.isConnected) return;
      if (j.status === 'fertig') return showStatus(el, t('box.printDone'));
      if (j.status === 'fehler') return el.replaceChildren(h('div', { class: 'status-card' }, t('guest.printError')));
      if (j.status === 'abgebrochen') return el.replaceChildren(h('div', { class: 'status-card' }, t('guest.printCancelled')));
      showStatus(el, j.problem ? t('box.printerNeedsHelp') : j.position > 0 ? t('box.queue', { pos: j.position + 1 }) : t('box.printing'), true);
      resetIdle();
      pollTimer = setTimeout(() => poll(jobId, el), 3000);
    }).catch(() => { pollTimer = setTimeout(() => poll(jobId, el), 6000); });
  }

  // ---------- QR code: photo to the phone ----------
  async function qrScreen(photo) {
    try {
      const s = await post(`/photos/${photo.id}/share`);
      screen = 'qr';
      const mins = Math.max(1, Math.round((s.expiresAt - Date.now()) / 60000));
      frame.replaceChildren(h('div', { class: 'box-screen', style: { justifyContent: 'center' } },
        h('div', { class: 'qr-card' },
          h('img', { src: s.qr, alt: t('box.qrAlt') }),
          h('div', { style: { fontSize: '22px', fontWeight: 800 } }, t('box.scanWithPhone')),
          h('div', { style: { color: '#5B6474', textAlign: 'center' } }, t('box.qrValid', { n: mins }))),
        h('div', { class: 'right' },
          h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, t('box.photoToPhone')),
          h('p', { class: 'muted', style: { fontSize: '18px' } }, t('box.noTyping')),
          h('button', { class: 'btn btn-primary btn-lg', onclick: () => result(photo) }, icon('back', 24), t('box.backToPhoto')),
          h('button', { class: 'btn btn-ghost btn-lg', onclick: live }, icon('again', 24), t('box.newPhoto')))));
      resetIdle();
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Mail with its own on-screen keyboard ----------
  function mailScreen(photo) {
    screen = 'mail';
    let text = '';
    let shift = false;
    const recipients = [];
    const display = h('div', { class: 'mail-display', role: 'textbox', 'aria-label': t('box.mailAddress') });
    const hint = h('div', { class: 'row', style: { minHeight: '44px' }, 'aria-live': 'polite' });
    const list = h('div', { class: 'row' });
    const err = h('div', { class: 'err', role: 'alert', style: { fontSize: '16px' } });
    const kbd = h('div', { class: 'kbd' });
    const sendBtn = h('button', { class: 'btn btn-primary btn-lg', style: { flex: '0 0 auto' }, onclick: send }, icon('mail', 24), t('guest.send'));
    const addBtn = h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '14px', fontWeight: 700 }, onclick: addRecipient }, t('guest.addAddress'));

    function render() {
      display.replaceChildren(...[text ? h('span', null, text) : null, h('span', { class: 'caret' }), text ? null : h('span', { class: 'placeholder' }, t('guest.mailPlaceholder'))].filter(Boolean));
      hint.replaceChildren();
      const s = suggestEmail(text);
      if (s) hint.append(h('span', { style: { color: 'var(--warn)', fontWeight: 600 } }, t('guest.didYouMean')), h('button', { class: 'chip suggest', onclick: () => { text = s; render(); } }, s), '?');
      list.replaceChildren(...recipients.map((r, i) => h('span', { class: 'recip' }, r, h('button', { 'aria-label': t('box.removeRecipient', { mail: r }), onclick: () => { recipients.splice(i, 1); render(); } }, '×'))));
      addBtn.hidden = recipients.length + 1 >= limits.maxRecipients;
      err.textContent = '';
    }
    function type(ch) { if (text.length < 120) text += ch; if (shift) { shift = false; renderKbd(); } render(); resetIdle(); }
    function back() { text = text.slice(0, -1); render(); resetIdle(); }
    function addDomain(d) { text = text.split('@')[0] + d; render(); }
    function addRecipient() {
      const v = text.trim().toLowerCase();
      if (!looksLikeEmail(v)) { err.textContent = t('box.finishAddress'); return false; }
      if (!recipients.includes(v)) recipients.push(v);
      text = '';
      render();
      return true;
    }
    async function send() {
      const all = [...recipients];
      const v = text.trim().toLowerCase();
      if (v) {
        if (!looksLikeEmail(v)) { err.textContent = t('guest.badMail', { mail: v }); return; }
        if (!all.includes(v)) all.push(v);
      }
      if (!all.length) { err.textContent = t('guest.enterMail'); return; }
      sendBtn.disabled = true;
      try {
        const r = await post(`/photos/${photo.id}/mail`, { recipients: all, lang: currentLanguage() });
        result(photo, t('guest.mailSent', { to: r.masked.join(', ') }));
      } catch (e) { err.textContent = e.message; sendBtn.disabled = false; }
    }
    function renderKbd() {
      // Keyboard layout from the language file (QWERTZ in German, QWERTY in English)
      const rows = t('box.keyboardRows').split(' ');
      kbd.replaceChildren(...rows.map((row, ri) => h('div', { class: 'kbd-row' },
        ri === 3 ? h('button', { class: 'wide', 'aria-pressed': String(shift), style: shift ? { background: 'var(--accent)' } : null, onclick: () => { shift = !shift; renderKbd(); } }, '⇧') : null,
        [...row].map((k) => { const c = shift ? k.toUpperCase() : k; return h('button', { onclick: () => type(c) }, c); }),
        ri === 3 ? h('button', { class: 'wide', 'aria-label': t('box.backspace'), onclick: back }, '⌫') : null)),
        h('div', { class: 'kbd-row' },
          ['@', '.', '-', '_', '+'].map((k) => h('button', { onclick: () => type(k) }, k)),
          t('box.keyboardTlds').split(' ').map((k) => h('button', { class: 'wide', onclick: () => type(k) }, k))));
    }
    keyHandler = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey && e.key !== '@') return;
      if (e.key === 'Backspace') { e.preventDefault(); back(); }
      else if (e.key === 'Enter') { e.preventDefault(); send(); }
      else if (e.key === 'Escape') { result(photo); }
      else if (e.key.length === 1 && /[A-Za-z0-9@._+\-]/.test(e.key)) { e.preventDefault(); type(e.key); }
    };

    frame.replaceChildren(h('div', { class: 'box-mail' },
      h('div', { class: 'row', style: { justifyContent: 'space-between', flexWrap: 'nowrap' } },
        h('button', { class: 'btn btn-ghost', style: { minHeight: '52px' }, onclick: () => result(photo) }, icon('back', 22), t('common.back')),
        h('h1', { style: { fontSize: '26px', fontWeight: 800 } }, t('box.whereToSend')),
        h('div', { style: { width: '110px' } })),
      list,
      h('div', { class: 'row', style: { flexWrap: 'nowrap', alignItems: 'stretch' } }, h('div', { class: 'grow', style: { minWidth: 0 } }, display), sendBtn),
      h('div', { class: 'row' },
        h('div', { class: 'hscroll grow', role: 'group', 'aria-label': t('guest.addDomain') },
          t('guest.domainChips').split(',').map((d) => d.trim()).filter(Boolean).map((d) => h('button', { class: 'chip', style: { fontSize: '17px', minHeight: '48px', padding: '8px 18px' }, onclick: () => addDomain(d) }, d))),
        addBtn),
      hint, err,
      h('div', { class: 'grow' }),
      kbd,
      h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, t('box.mailFootnote', { max: limits.maxRecipients }))));
    renderKbd();
    render();
    resetIdle();
  }

  startCamera();

  return () => {
    stopCamera();
    clearTimeout(idleTimer); clearTimeout(pollTimer); clearInterval(countTimer); clearInterval(watchTimer);
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVisible);
    try { if (wakeLock) wakeLock.release(); } catch { /* ignore */ }
  };
}

function message(text, onRetry) {
  return h('div', { class: 'box' }, h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
    icon('camera', 56),
    h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, t('app.name')),
    h('p', { class: 'muted', style: { fontSize: '18px', maxWidth: '520px' } }, text),
    h('div', { class: 'row', style: { justifyContent: 'center' } },
      onRetry ? h('button', { class: 'btn btn-primary', onclick: onRetry }, t('box.checkAgain')) : null,
      h('a', { class: 'btn btn-ghost', href: '#/' }, t('signin.toStart'))),
    legalLinks()));
}

function pairScreen(root) {
  const err = h('div', { class: 'err', role: 'alert' });
  const code = h('input', { class: 'input', inputmode: 'numeric', maxlength: 7, autocomplete: 'one-time-code', placeholder: t('signin.sixDigits'), 'aria-label': t('signin.pairCode'),
    style: { fontSize: '32px', letterSpacing: '.25em', textAlign: 'center', minHeight: '72px', maxWidth: '340px' } });
  async function pair(e) {
    e.preventDefault();
    err.textContent = '';
    try {
      const r = await post('/devices/pair', { code: code.value }, { noDevice: true });
      setToken(r.token);
      box(root);
    } catch (ex) { err.textContent = ex.message; }
  }
  mount(root, h('div', { class: 'box' }, h('form', { class: 'box-screen', onsubmit: pair, style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center', gap: '18px' } },
    h('div', { class: 'app-icon' }, icon('camera', 34)),
    h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, t('box.pairTitle')),
    h('p', { class: 'muted', style: { fontSize: '18px', maxWidth: '560px' } }, t('box.pairText')),
    code,
    h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, t('box.pair')),
    err,
    h('a', { href: '#/', class: 'small', style: { color: 'var(--muted)' } }, t('signin.toStart')),
    legalLinks())));
  code.focus();
}
