// Gäste-Ansicht auf dem eigenen Handy: Foto machen/wählen, drucken, speichern, per Mail schicken.
import { h, mount, icon, toast, legalLinks } from '../ui.js';
import { get, post, put, patch, setToken, getToken, apiUrl, uploadPhoto, savedName, rememberName } from '../api.js';
import { applyUi } from '../theme.js';
import { createEditor } from '../layout.js';
import { shrinkFile, saveToDevice, suggestEmail, looksLikeEmail } from '../photo.js';

const MAIL_KEY = 'fotobox-mail';
const NAME_MAX = 30;

const AUTO_KEY = 'fotobox-name-auto';
const autoName = () => { try { return localStorage.getItem(AUTO_KEY) || ''; } catch { return ''; } };
const setAutoName = (v) => { try { localStorage.setItem(AUTO_KEY, v); } catch { /* privater Modus */ } };
let staffTried = false; // höchstens ein Versuch pro Aufruf der Seite, damit nichts im Kreis läuft

export default async function gast(root, { match, mode }) {
  // Beitritt über den QR-Code: #/p/K7Q4MZ
  if (mode === 'join') {
    mount(root, h('div', { class: 'mobile' }, h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), 'Verbinde mit der Fotobox …')));
    try {
      const r = await post('/devices/join', { code: match[1], name: savedName() }, { noDevice: !getToken() });
      if (r.token) setToken(r.token);
      history.replaceState(null, '', '#/gast');
      return gast(root, {});
    } catch (e) {
      // Der Code soll auch nach einem Fehlversuch nicht in Adresszeile und Verlauf stehen bleiben
      history.replaceState(null, '', '#/');
      return mount(root, closed(e.message));
    }
  }

  let info;
  try { info = await get('/info'); } catch (e) { return mount(root, closed(e.message)); }
  if ((!info.device || info.device.kind !== 'gast') && info.user && !staffTried) {
    // Angemeldet (Admin oder Helfer): dieses Gerät braucht keinen Code, solange die Anmeldung gilt
    staffTried = true;
    try {
      const r = await post('/devices/join', { name: savedName() }, { noDevice: true });
      if (r.token) setToken(r.token);
      return gast(root, {});
    } catch (e) { return mount(root, closed(e.message)); }
  }
  if (!info.device || info.device.kind !== 'gast') return mount(root, closed('Scanne den QR-Code an der Fotobox, um loszulegen.'));
  staffTried = false;
  if (info.device.blocked) return mount(root, closed('Dieses Handy wurde für die Fotobox gesperrt.'));
  if (!info.party || !info.party.open) return mount(root, closed('Der Gäste-Zugang ist gerade geschlossen.'));
  if (info.ui) applyUi(info.ui);
  let nick = info.device.nick || '';
  // Angemeldet und noch kein Name: einmal den Vornamen aus der Anmeldung eintragen. Wer ihn löscht, bekommt ihn nicht wieder.
  const given = (info.user && info.user.given) || '';
  if (given && autoName() !== given) {
    if (!nick && !savedName()) { try { nick = (await put('/devices/me/name', { name: given })).nick || ''; } catch { /* dann eben ohne Namen */ } }
    setAutoName(given);
  }
  rememberName(nick || savedName());

  let printsUsed = info.device.printsUsed;
  const limits = info.limits;
  let pollTimer = null;
  const staff = !!info.device.staff; // angemeldeter Admin oder Helfer: keine Limits
  const left = () => (staff ? limits.maxCopies : Math.max(0, limits.guestPrintLimit - printsUsed));

  // ---------- Startbildschirm ----------
  function startScreen() {
    const cam = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'sr-only', id: 'cam', onchange: onFile });
    const gal = h('input', { type: 'file', accept: 'image/*', class: 'sr-only', id: 'gal', onchange: onFile });
    const l = left();
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'center', style: { paddingTop: '6vh' } },
        h('div', { class: 'app-icon' }, icon('camera', 34)),
        h('h1', { style: { fontSize: '28px', fontWeight: 800 } }, 'Fotobox'),
        h('div', { class: 'muted' }, `${info.party.name} · ${info.party.dateLabel}`)),
      h('div', { class: 'grow' }),
      h('label', { class: 'btn btn-primary btn-lg', for: 'cam' }, icon('camera', 28), 'Foto machen'), cam,
      h('label', { class: 'btn btn-ghost btn-lg', for: 'gal', style: { fontSize: '18px', fontWeight: 700 } }, icon('image', 24), 'Aus Galerie wählen'), gal,
      staff ? null : h('div', { class: 'row', style: { justifyContent: 'center', color: 'var(--muted)', fontSize: '15px' } },
        h('span', { class: 'dots', 'aria-hidden': 'true' }, Array.from({ length: limits.guestPrintLimit }, (_, i) => h('span', { class: i < l ? 'on' : '' }))),
        `Noch ${l} von ${limits.guestPrintLimit} Abzügen frei`),
      nameField(),
      legalLinks()));
  }

  // Freiwilliger Name: ein Feld, kein eigener Schritt. Gespeichert wird beim Verlassen des Feldes oder mit „Fertig“.
  function nameField() {
    // Ohne Erklärtext: Die Zeile unter dem Feld erscheint nur kurz als Rückmeldung nach dem Speichern
    const note = h('div', { class: 'nick-note', 'aria-live': 'polite' });
    const input = h('input', { class: 'input', id: 'nick', value: nick, maxlength: NAME_MAX, placeholder: 'Dein Name (freiwillig)', 'aria-label': 'Dein Name (freiwillig)',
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
        note.textContent = nick ? 'Gespeichert.' : 'Name entfernt.';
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
    mount(root, h('div', { class: 'mobile' }, h('div', { class: 'center', style: { marginTop: '30vh' } }, h('div', { class: 'spinner' }), 'Foto wird hochgeladen …')));
  }

  async function upload(blob) {
    uploading();
    try {
      photoScreen(await uploadPhoto(blob));
    } catch (ex) { uploadFailed(blob, ex); }
  }

  // Upload fehlgeschlagen: Meldung bleibt stehen, das Foto geht nicht verloren.
  function uploadFailed(blob, err) {
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'center', role: 'alert', style: { marginTop: '22vh' } },
        h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, 'Das Foto ist nicht angekommen'),
        h('p', { class: 'muted' }, err.message)),
      h('div', { class: 'grow' }),
      h('button', { class: 'btn btn-primary btn-lg', onclick: () => upload(blob) }, icon('again', 24), 'Erneut versuchen'),
      h('button', { class: 'btn btn-ghost btn-lg', style: { fontSize: '18px', fontWeight: 700 }, onclick: startScreen }, 'Anderes Foto wählen')));
  }

  // ---------- Design, Format und Ausschnitt ----------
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

  // ---------- Foto: drucken, speichern, mailen ----------
  function photoScreen(photo, statusText) {
    let copies = 1;
    const seg = h('div', { role: 'group', 'aria-label': 'Anzahl', style: { display: 'grid', gridTemplateColumns: `repeat(${limits.maxCopies}, minmax(0,1fr))`, gap: '12px' } });
    const printBtn = h('button', { class: 'btn btn-primary btn-lg', onclick: () => doPrint(photo, copies) }, icon('print', 24), 'Jetzt drucken');
    const status = h('div', { 'aria-live': 'polite' });
    function renderSeg() {
      seg.replaceChildren(...Array.from({ length: limits.maxCopies }, (_, i) => {
        const n = i + 1;
        return h('button', {
          class: 'btn', 'aria-pressed': String(copies === n), disabled: n > left(),
          style: { border: `2px solid ${copies === n ? 'var(--accent)' : 'var(--border)'}`, background: copies === n ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: '18px', fontWeight: 800, minHeight: '56px', borderRadius: '16px' },
          onclick: () => { copies = n; renderSeg(); },
        }, n === 1 ? '1 Abzug' : `${n} Abzüge`);
      }));
      printBtn.disabled = left() < copies || left() === 0;
    }
    renderSeg();
    mount(root, h('div', { class: 'mobile' },
      h('div', { class: 'row', style: { justifyContent: 'space-between' } },
        h('button', { class: 'btn btn-ghost', 'aria-label': 'Zurück', onclick: () => { clearTimeout(pollTimer); startScreen(); } }, icon('back', 20)),
        h('div', { style: { fontWeight: 700, fontSize: '17px' } }, 'Dein Abzug'),
        h('div', { style: { width: '44px' } })),
      h('div', { class: 'print-preview' }, h('img', { src: apiUrl(photo.previewUrl), alt: 'Vorschau deines Abzugs' })),
      left() > 0 ? [seg, printBtn] : h('div', { class: 'status-card' }, 'Dein Druck-Kontingent ist aufgebraucht. Speichern und Mail gehen weiterhin.'),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: '12px' } },
        h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, onclick: () => save(photo) }, icon('download', 20), 'Speichern'),
        h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, disabled: !info.mail, onclick: () => mailSheet(photo) }, icon('mail', 20), 'Per Mail')),
      h('button', { class: 'btn btn-ghost', style: { minHeight: '56px', borderRadius: '16px', fontWeight: 700 }, onclick: () => editScreen(photo) }, icon('image', 20), 'Design und Ausschnitt anpassen'),
      status,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn btn-ghost', onclick: () => { clearTimeout(pollTimer); startScreen(); } }, icon('camera', 20), 'Noch ein Foto'),
      h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, '„Speichern“ legt das Foto mit Partyleiste in deine Fotos (iPhone: „Bild sichern“ im Teilen-Menü).')));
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
      if (j.status === 'fertig') return showStatus(el, 'Fertig! Hol dir deinen Abzug am Drucker.');
      if (j.status === 'fehler') return el.replaceChildren(h('div', { class: 'status-card' }, 'Beim Drucken ist etwas schiefgegangen. Sag dem Gastgeber Bescheid.'));
      if (j.status === 'abgebrochen') return el.replaceChildren(h('div', { class: 'status-card' }, 'Der Druck wurde abgebrochen.'));
      const txt = j.problem ? 'Der Drucker braucht kurz Hilfe (Papier oder Farbband). Dein Abzug kommt danach, sag dem Gastgeber Bescheid.' : j.status === 'freigabe' ? 'Wartet auf Freigabe durch den Gastgeber …'
        : j.position > 0 ? `In der Warteschlange: Platz ${j.position + 1}. Abholen am Drucker.` : 'Wird gerade gedruckt …';
      showStatus(el, txt, true);
      pollTimer = setTimeout(() => poll(jobId), 3000);
    }).catch(() => { pollTimer = setTimeout(() => poll(jobId), 6000); });
  }

  async function save(photo) {
    try {
      const fresh = await get(`/photos/${photo.id}`);
      const r = await saveToDevice(apiUrl(fresh.downloadUrl), `fotobox-${String(photo.no).padStart(4, '0')}.jpg`);
      if (r === 'downloaded') toast('Foto heruntergeladen.');
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Mail-Eingabe ----------
  function mailSheet(photo) {
    let remembered = '';
    try { remembered = localStorage.getItem(MAIL_KEY) || ''; } catch { /* egal */ }
    const inputs = [];
    const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
    const hint = h('div', { 'aria-live': 'polite' });
    const err = h('div', { class: 'err', role: 'alert' });
    const remember = h('input', { type: 'checkbox', checked: !!remembered });
    let active = null;

    function addInput(value = '') {
      const inp = h('input', { class: 'input email-big', type: 'email', inputmode: 'email', autocomplete: inputs.length ? 'off' : 'email', autocapitalize: 'off', spellcheck: 'false', placeholder: 'name@beispiel.de', value, 'aria-label': `Mailadresse ${inputs.length + 1}` });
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
      if (s) hint.appendChild(h('div', { class: 'row small' }, h('span', { style: { color: 'var(--warn)', fontWeight: 600 } }, 'Meintest du'),
        h('button', { class: 'chip suggest', onclick: () => { active.value = s; check(); } }, s), '?'));
    }
    function addDomain(d) {
      const inp = active || inputs[0];
      inp.value = inp.value.split('@')[0] + d;
      inp.focus();
      check();
    }
    const addBtn = h('button', { class: 'chip', style: { border: '1px dashed var(--border)', background: 'transparent' }, onclick: () => addInput().focus() }, '+ weitere Adresse');

    const close = () => bg.remove();
    async function send() {
      err.textContent = '';
      const recipients = inputs.map((i) => i.value.trim()).filter(Boolean);
      if (!recipients.length) { err.textContent = 'Bitte eine Mailadresse eingeben.'; return; }
      const bad = recipients.find((x) => !looksLikeEmail(x));
      if (bad) { err.textContent = `„${bad}“ sieht nicht wie eine Mailadresse aus.`; return; }
      try {
        sendBtn.disabled = true;
        const r = await post(`/photos/${photo.id}/mail`, { recipients });
        try { if (remember.checked) localStorage.setItem(MAIL_KEY, recipients[0]); else localStorage.removeItem(MAIL_KEY); } catch { /* egal */ }
        close();
        showStatus(photoScreen.status, `Ist unterwegs an ${r.masked.join(', ')}. Kommt in 1 bis 2 Minuten, sonst im Spam-Ordner nachsehen.`);
      } catch (e) { err.textContent = e.message; sendBtn.disabled = false; }
    }
    const sendBtn = h('button', { class: 'btn btn-primary btn-lg', onclick: send }, 'Senden');

    const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) close(); } },
      h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Per Mail schicken' },
        h('div', { class: 'grip', 'aria-hidden': 'true' }),
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('h2', { style: { fontSize: '22px', fontWeight: 800 } }, 'Per Mail schicken'),
          h('button', { class: 'btn btn-ghost', 'aria-label': 'Schließen', onclick: close }, icon('close', 18))),
        h('div', { class: 'field', style: { color: 'var(--muted)', fontSize: '14px', fontWeight: 600 } }, 'Deine Mailadresse'),
        list, hint,
        h('div', { class: 'hscroll', role: 'group', 'aria-label': 'Endung ergänzen' },
          ['@web.de', '@gmail.com', '@gmx.de', '@icloud.com', '@t-online.de', '@outlook.de'].map((d) => h('button', { class: 'chip', onclick: () => addDomain(d) }, d))),
        addBtn,
        h('label', { class: 'check', style: { color: 'var(--muted)' } }, remember, h('span', null, 'Adresse auf diesem Handy merken, dann musst du sie beim nächsten Foto nicht neu tippen.')),
        sendBtn, err,
        h('p', { class: 'small', style: { textAlign: 'center', color: 'var(--muted-2)' } }, `Höchstens ${limits.maxRecipients} Empfänger. Die Adresse wird nach dem Versand auf dem Server gelöscht.`)));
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
      h('h1', { style: { fontSize: '24px', fontWeight: 800 } }, 'Fotobox'),
      h('p', { class: 'muted', style: { maxWidth: '320px' } }, text),
      h('a', { class: 'btn btn-ghost', href: '#/', style: { marginTop: '12px' } }, 'Party-Code eingeben')),
    h('div', { class: 'grow' }),
    legalLinks());
}
