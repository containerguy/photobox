// Box-Ansicht fürs Tablet: Live-Bild, Countdown, danach Drucken, Mail, QR-Code aufs Handy.
import { h, mount, icon, toast, legalLinks } from '../ui.js';
import { get, post, patch, setToken, apiUrl, uploadPhoto } from '../api.js';
import { applyUi } from '../theme.js';
import { createStage, fitStage, createChooser, createEditor, findDesign, textMode } from '../layout.js';
import { canvasToBlob, shrinkFile, suggestEmail, looksLikeEmail } from '../photo.js';

const COUNTDOWN = 3;
const IDLE_MS = 90_000; // ohne Eingabe zurück zum Live-Bild

let staffTried = false; // höchstens ein Versuch pro Aufruf der Seite

export default async function box(root) {
  let info;
  try { info = await get('/info'); } catch (e) { mount(root, message(e.message)); return; }
  if (info.box === false) { mount(root, message(BOX_OFF)); return; }
  if ((!info.device || info.device.kind !== 'box') && info.user && !staffTried) {
    // Angemeldet (Admin oder Helfer): dieses Gerät wird ohne Kopplungscode zur Box, solange die Anmeldung gilt
    staffTried = true;
    try {
      const r = await post('/devices/pair', {}, { noDevice: true });
      if (r.token) setToken(r.token);
      return box(root);
    } catch { /* dann eben mit Code */ }
  }
  if (!info.device || info.device.kind !== 'box') { pairScreen(root); return; }
  staffTried = false;
  if (info.device.blocked) { mount(root, message('Dieses Tablet wurde gesperrt.')); return; }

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

  // Gewähltes Design und Format. Das Live-Bild zeigt genau den Ausschnitt, der später auf dem Abzug landet.
  const look = { design: info.layout.defaultDesign, orientation: info.layout.defaultOrientation, text: info.layout.text.default };
  const liveStage = createStage(info, look);
  liveStage.photo.appendChild(video);
  const liveWrap = h('div', { class: 'stage-wrap' }, liveStage.el);
  const liveSide = h('div', { class: 'live-side' });
  const liveEl = h('div', { class: 'box-live' }, liveWrap, liveSide);
  const fitter = fitStage(liveStage, liveWrap);
  const chooser = createChooser(info, look, () => { liveStage.apply(); fitter.fit(); });
  const chooserPanel = h('div', { class: 'box-chooser', hidden: true },
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('b', null, 'Design und Format'),
      h('button', { class: 'btn btn-ghost', onclick: () => showChooser(false) }, 'Fertig')),
    chooser.el);
  // Die Auswahl schiebt das Live-Bild nach oben, damit das Banner beim Wählen sichtbar bleibt
  function showChooser(on) {
    chooserPanel.hidden = !on;
    liveEl.classList.toggle('choosing', on);
    fitter.fit();
  }
  let editor = null;
  const canChoose = () => info.layout.designs.length > 1 || info.layout.orientation === 'wahl' || info.layout.text.choice;

  // Der Admin hat die Box-Ansicht abgeschaltet: Kamera aus, neutraler Hinweis. Beim Einschalten genügt Neuladen.
  let off = false;
  function switchOff() {
    if (off) return;
    off = true;
    screen = 'aus';
    keyHandler = null;
    clearTimeout(idleTimer); clearTimeout(pollTimer); clearInterval(countTimer); clearInterval(watchTimer);
    if (editor) { editor.stop(); editor = null; }
    stopCamera();
    mount(root, message(BOX_OFF, () => location.reload()));
  }
  const watchTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshLayout(); }, 60_000);

  // Hat der Admin Designs oder Format geändert, übernimmt die Box das beim nächsten Live-Bild
  function refreshLayout() {
    get('/info').then((i) => {
      if (i.box === false) { switchOff(); return; }
      if (i.ui) applyUi(i.ui);
      info.party = i.party; info.mail = i.mail;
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
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* nicht unterstützt */ }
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

  // ---------- Kamera ----------
  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return cameraError('Dieser Browser gibt die Kamera nicht frei. Die Seite muss über https geöffnet sein.');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } } });
      video.srcObject = stream;
      await video.play().catch(() => {});
      if (screen === 'live') live();
    } catch (e) {
      cameraError(e && e.name === 'NotAllowedError' ? 'Die Kamera ist nicht freigegeben. Bitte im Browser den Kamera-Zugriff für diese Seite erlauben.' : 'Die Kamera konnte nicht gestartet werden.');
    }
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  function cameraError(text) {
    // Notlösung: Foto über die Kamera-App des Tablets
    const file = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'sr-only', id: 'boxfile', onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try { upload(await shrinkFile(f)); } catch (ex) { toast(ex.message, true); }
    } });
    frame.replaceChildren(h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
      icon('camera', 56),
      h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, 'Kamera nicht verfügbar'),
      h('p', { class: 'muted', style: { maxWidth: '520px', fontSize: '18px' } }, text),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { class: 'btn btn-primary btn-lg', onclick: startCamera }, 'Nochmal versuchen'),
        h('label', { class: 'btn btn-ghost btn-lg', for: 'boxfile' }, 'Kamera-App benutzen'), file)));
  }

  // ---------- Live-Bild ----------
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
      h('div', { class: 'pill' }, info.party ? `${info.party.name} · ${info.party.dateLabel}` : 'Fotobox'),
      h('button', { class: 'btn btn-primary btn-xl', onclick: shoot }, icon('camera', 34), 'Foto machen'),
      canChoose() ? h('button', { class: 'btn btn-ghost btn-lg', onclick: () => showChooser(chooserPanel.hidden) }, icon('image', 24), 'Design und Format') : null,
      h('div', { class: 'hint' }, `So kommt das Foto auf den Abzug. Nach dem Tippen läuft ein Countdown von ${COUNTDOWN} Sekunden.`));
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
      if (!w || !hh) throw new Error('Die Kamera liefert noch kein Bild.');
      const c = document.createElement('canvas');
      c.width = w; c.height = hh;
      const ctx = c.getContext('2d');
      // Nur die Vorschau ist gespiegelt. Gespeichert wird seitenrichtig, damit Schrift auf dem Abzug lesbar bleibt.
      ctx.drawImage(video, 0, 0, w, hh);
      upload(await canvasToBlob(c, 0.92));
    } catch (e) { toast(e.message, true); live(); }
  }

  async function upload(blob) {
    screen = 'upload';
    frame.replaceChildren(h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center' } }, h('div', { class: 'spinner' }), h('div', { style: { fontSize: '22px', fontWeight: 700 } }, 'Foto wird entwickelt …')));
    clearTimeout(idleTimer);
    try {
      const photo = await uploadPhoto(blob, look);
      if (screen === 'upload') result(photo);
    } catch (e) { if (e.code === 'box_off') switchOff(); else if (screen === 'upload') uploadFailed(blob, e); }
  }

  // Upload fehlgeschlagen: Meldung bleibt stehen, das Foto geht nicht verloren.
  function uploadFailed(blob, err) {
    screen = 'uploadfehler';
    keyHandler = null;
    const big = { minHeight: '64px', borderRadius: '16px', fontSize: '18px', fontWeight: 700 };
    frame.replaceChildren(h('div', { class: 'box-screen', role: 'alert', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
      icon('again', 56),
      h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, 'Das Foto ist nicht angekommen'),
      h('p', { class: 'muted', style: { maxWidth: '520px', fontSize: '18px' } }, err.message),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { class: 'btn btn-primary btn-lg', onclick: () => upload(blob) }, 'Erneut versuchen'),
        h('button', { class: 'btn btn-ghost', style: big, onclick: live }, icon('camera', 24), 'Neues Foto'))));
    resetIdle();
  }

  // ---------- Ergebnis ----------
  function result(photo, note) {
    screen = 'result';
    if (editor) { editor.stop(); editor = null; }
    keyHandler = null;
    clearTimeout(pollTimer);
    let copies = 1;
    const status = h('div', { 'aria-live': 'polite' });
    const seg = h('div', { role: 'group', 'aria-label': 'Anzahl Abzüge', style: { display: 'grid', gridTemplateColumns: `repeat(${limits.maxCopies}, minmax(0,1fr))`, gap: '10px' } });
    function renderSeg() {
      seg.replaceChildren(...Array.from({ length: limits.maxCopies }, (_, i) => {
        const n = i + 1;
        return h('button', { class: 'btn', 'aria-pressed': String(copies === n),
          style: { border: `2px solid ${copies === n ? 'var(--accent)' : 'var(--border)'}`, background: copies === n ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: '18px', fontWeight: 800, minHeight: '56px', borderRadius: '16px' },
          onclick: () => { copies = n; renderSeg(); } }, n === 1 ? '1 Abzug' : `${n} Abzüge`);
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
    } }, icon('print', 26), 'Drucken');
    const big = { minHeight: '64px', borderRadius: '16px', fontSize: '18px', fontWeight: 700 };
    frame.replaceChildren(h('div', { class: 'box-screen' },
      h('div', { class: 'left' },
        h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: 'Vorschau des Abzugs' })),
        h('div', { class: 'muted' }, 'So sieht dein Abzug aus')),
      h('div', { class: 'right' },
        seg, printBtn,
        h('button', { class: 'btn btn-ghost', style: big, disabled: !info.mail, onclick: () => mailScreen(photo) }, icon('mail', 24), 'Per Mail schicken'),
        h('button', { class: 'btn btn-ghost', style: big, onclick: () => qrScreen(photo) }, icon('qr', 24), 'Aufs Handy laden'),
        h('button', { class: 'btn btn-ghost', style: big, onclick: () => editScreen(photo) }, icon('image', 24), 'Design und Ausschnitt'),
        status,
        h('button', { class: 'btn btn-ghost', style: { ...big, background: 'transparent', border: '2px solid var(--border)' }, onclick: live }, icon('again', 24), 'Neues Foto'))));
    if (note) showStatus(status, note);
    resetIdle();
  }

  // ---------- Design, Format und Ausschnitt nach der Aufnahme ----------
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
      if (j.status === 'fertig') return showStatus(el, 'Fertig! Der Abzug liegt im Drucker.');
      if (j.status === 'fehler') return el.replaceChildren(h('div', { class: 'status-card' }, 'Beim Drucken ist etwas schiefgegangen. Sag dem Gastgeber Bescheid.'));
      if (j.status === 'abgebrochen') return el.replaceChildren(h('div', { class: 'status-card' }, 'Der Druck wurde abgebrochen.'));
      showStatus(el, j.problem ? 'Der Drucker braucht kurz Hilfe (Papier oder Farbband). Sag dem Gastgeber Bescheid, der Abzug kommt danach.' : j.position > 0 ? `Warteschlange: Platz ${j.position + 1}` : 'Wird gedruckt, das dauert etwa eine Minute …', true);
      resetIdle();
      pollTimer = setTimeout(() => poll(jobId, el), 3000);
    }).catch(() => { pollTimer = setTimeout(() => poll(jobId, el), 6000); });
  }

  // ---------- QR-Code: Foto aufs Handy ----------
  async function qrScreen(photo) {
    try {
      const s = await post(`/photos/${photo.id}/share`);
      screen = 'qr';
      const mins = Math.max(1, Math.round((s.expiresAt - Date.now()) / 60000));
      frame.replaceChildren(h('div', { class: 'box-screen', style: { justifyContent: 'center' } },
        h('div', { class: 'qr-card' },
          h('img', { src: s.qr, alt: 'QR-Code zum Herunterladen des Fotos' }),
          h('div', { style: { fontSize: '22px', fontWeight: 800 } }, 'Mit der Handy-Kamera scannen'),
          h('div', { style: { color: '#5B6474', textAlign: 'center' } }, `Dann „Foto speichern“ tippen. Der Code gilt ${mins} Minuten.`)),
        h('div', { class: 'right' },
          h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, 'Foto aufs Handy'),
          h('p', { class: 'muted', style: { fontSize: '18px' } }, 'Kein Tippen, keine App. Einfach scannen und speichern.'),
          h('button', { class: 'btn btn-primary btn-lg', onclick: () => result(photo) }, icon('back', 24), 'Zurück zum Foto'),
          h('button', { class: 'btn btn-ghost btn-lg', onclick: live }, icon('again', 24), 'Neues Foto'))));
      resetIdle();
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Mail mit eigener Bildschirmtastatur ----------
  function mailScreen(photo) {
    screen = 'mail';
    let text = '';
    let shift = false;
    const recipients = [];
    const display = h('div', { class: 'mail-display', role: 'textbox', 'aria-label': 'Mailadresse' });
    const hint = h('div', { class: 'row', style: { minHeight: '44px' }, 'aria-live': 'polite' });
    const list = h('div', { class: 'row' });
    const err = h('div', { class: 'err', role: 'alert', style: { fontSize: '16px' } });
    const kbd = h('div', { class: 'kbd' });
    const sendBtn = h('button', { class: 'btn btn-primary btn-lg', style: { flex: '0 0 auto' }, onclick: send }, icon('mail', 24), 'Senden');
    const addBtn = h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '14px', fontWeight: 700 }, onclick: addRecipient }, '+ weitere Adresse');

    function render() {
      display.replaceChildren(...[text ? h('span', null, text) : null, h('span', { class: 'caret' }), text ? null : h('span', { class: 'placeholder' }, 'name@beispiel.de')].filter(Boolean));
      hint.replaceChildren();
      const s = suggestEmail(text);
      if (s) hint.append(h('span', { style: { color: 'var(--warn)', fontWeight: 600 } }, 'Meintest du'), h('button', { class: 'chip suggest', onclick: () => { text = s; render(); } }, s), '?');
      list.replaceChildren(...recipients.map((r, i) => h('span', { class: 'recip' }, r, h('button', { 'aria-label': `${r} entfernen`, onclick: () => { recipients.splice(i, 1); render(); } }, '×'))));
      addBtn.hidden = recipients.length + 1 >= limits.maxRecipients;
      err.textContent = '';
    }
    function type(ch) { if (text.length < 120) text += ch; if (shift) { shift = false; renderKbd(); } render(); resetIdle(); }
    function back() { text = text.slice(0, -1); render(); resetIdle(); }
    function addDomain(d) { text = text.split('@')[0] + d; render(); }
    function addRecipient() {
      const v = text.trim().toLowerCase();
      if (!looksLikeEmail(v)) { err.textContent = 'Erst die Adresse fertig tippen.'; return false; }
      if (!recipients.includes(v)) recipients.push(v);
      text = '';
      render();
      return true;
    }
    async function send() {
      const all = [...recipients];
      const v = text.trim().toLowerCase();
      if (v) {
        if (!looksLikeEmail(v)) { err.textContent = `„${v}“ sieht nicht wie eine Mailadresse aus.`; return; }
        if (!all.includes(v)) all.push(v);
      }
      if (!all.length) { err.textContent = 'Bitte eine Mailadresse eingeben.'; return; }
      sendBtn.disabled = true;
      try {
        const r = await post(`/photos/${photo.id}/mail`, { recipients: all });
        result(photo, `Ist unterwegs an ${r.masked.join(', ')}. Kommt in 1 bis 2 Minuten, sonst im Spam-Ordner nachsehen.`);
      } catch (e) { err.textContent = e.message; sendBtn.disabled = false; }
    }
    function renderKbd() {
      const rows = ['1234567890', 'qwertzuiop', 'asdfghjkl', 'yxcvbnm'];
      kbd.replaceChildren(...rows.map((row, ri) => h('div', { class: 'kbd-row' },
        ri === 3 ? h('button', { class: 'wide', 'aria-pressed': String(shift), style: shift ? { background: 'var(--accent)' } : null, onclick: () => { shift = !shift; renderKbd(); } }, '⇧') : null,
        [...row].map((k) => { const c = shift ? k.toUpperCase() : k; return h('button', { onclick: () => type(c) }, c); }),
        ri === 3 ? h('button', { class: 'wide', 'aria-label': 'Löschen', onclick: back }, '⌫') : null)),
        h('div', { class: 'kbd-row' },
          ['@', '.', '-', '_', '+'].map((k) => h('button', { onclick: () => type(k) }, k)),
          ['.de', '.com'].map((k) => h('button', { class: 'wide', onclick: () => type(k) }, k))));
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
        h('button', { class: 'btn btn-ghost', style: { minHeight: '52px' }, onclick: () => result(photo) }, icon('back', 22), 'Zurück'),
        h('h1', { style: { fontSize: '26px', fontWeight: 800 } }, 'Wohin sollen wir das Foto schicken?'),
        h('div', { style: { width: '110px' } })),
      list,
      h('div', { class: 'row', style: { flexWrap: 'nowrap', alignItems: 'stretch' } }, h('div', { class: 'grow', style: { minWidth: 0 } }, display), sendBtn),
      h('div', { class: 'row' },
        h('div', { class: 'hscroll grow', role: 'group', 'aria-label': 'Endung ergänzen' },
          ['@web.de', '@gmail.com', '@gmx.de', '@icloud.com', '@t-online.de', '@outlook.de'].map((d) => h('button', { class: 'chip', style: { fontSize: '17px', minHeight: '48px', padding: '8px 18px' }, onclick: () => addDomain(d) }, d))),
        addBtn),
      hint, err,
      h('div', { class: 'grow' }),
      kbd,
      h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, `Höchstens ${limits.maxRecipients} Empfänger. Die Adresse wird nur für diese eine Mail benutzt und danach gelöscht.`)));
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
    try { if (wakeLock) wakeLock.release(); } catch { /* egal */ }
  };
}

const BOX_OFF = 'Die Box-Ansicht ist gerade ausgeschaltet. Fotos gehen weiter mit dem eigenen Handy über den QR-Code.';

function message(text, onRetry) {
  return h('div', { class: 'box' }, h('div', { class: 'box-screen', style: { flexDirection: 'column', justifyContent: 'center', textAlign: 'center' } },
    icon('camera', 56),
    h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, 'Fotobox'),
    h('p', { class: 'muted', style: { fontSize: '18px', maxWidth: '520px' } }, text),
    h('div', { class: 'row', style: { justifyContent: 'center' } },
      onRetry ? h('button', { class: 'btn btn-primary', onclick: onRetry }, 'Erneut prüfen') : null,
      h('a', { class: 'btn btn-ghost', href: '#/' }, 'Zur Startseite')),
    legalLinks()));
}

function pairScreen(root) {
  const err = h('div', { class: 'err', role: 'alert' });
  const code = h('input', { class: 'input', inputmode: 'numeric', maxlength: 7, autocomplete: 'one-time-code', placeholder: '6 Ziffern', 'aria-label': 'Kopplungscode',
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
    h('h1', { style: { fontSize: '30px', fontWeight: 800 } }, 'Dieses Tablet als Fotobox koppeln'),
    h('p', { class: 'muted', style: { fontSize: '18px', maxWidth: '560px' } }, 'Den Kopplungscode erzeugst du im Admin-Bereich unter „Geräte“. Er gilt 10 Minuten.'),
    code,
    h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Koppeln'),
    err,
    h('a', { href: '#/', class: 'small', style: { color: 'var(--muted)' } }, 'Zur Startseite'),
    legalLinks())));
  code.focus();
}
