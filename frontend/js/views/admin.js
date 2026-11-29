// Admin-Bereich. Rolle "admin" sieht alles, Rolle "helfer" nur Übersicht und Fotos.
import { h, mount, icon, logo, toast, modal, confirmBox, fmtTime, fmtDateTime, photoNo, ago, legalLinks } from '../ui.js';
import { get, post, patch, put, del, apiUrl } from '../api.js';
import { THEMES, ACCENTS, applyUi } from '../theme.js';
import { createEditor } from '../layout.js';

const PAGES = [
  ['uebersicht', 'Übersicht', false],
  ['fotos', 'Fotos', false],
  ['protokoll', 'Protokoll', true],
  ['geraete', 'Geräte', true],
  ['drucker', 'Drucker', true],
  ['party', 'Party & Aushang', true],
  ['einstellungen', 'Einstellungen', true],
];
const ACTIONS = { hochgeladen: ['Hochgeladen', ''], druck: ['Druck', 'accent'], mail: ['Mail', 'info'], download: ['Download', 'ok'], qr: ['QR-Code', 'ok'], abgewiesen: ['Abgewiesen', 'danger'],
  anmeldung: ['Anmeldung', 'warn'], beigetreten: ['Beigetreten', ''], gekoppelt: ['Gekoppelt', ''], geloescht: ['Gelöscht', 'danger'], party: ['Party', 'warn'], geraet: ['Gerät', ''], drucker: ['Drucker', ''], einstellungen: ['Einstellungen', ''], abzug: ['Abzug', 'info'], speicher: ['Speicher', 'warn'], nextcloud: ['Nextcloud', 'info'], mail_gesendet: ['Mail gesendet', 'info'], mail_fehler: ['Mail-Fehler', 'danger'], druck_fertig: ['Gedruckt', 'ok'], druck_fehler: ['Druckfehler', 'danger'] };
const JOB = { freigabe: ['Wartet auf Freigabe', 'warn'], wartet: ['Wartet', ''], druckt: ['Druckt', 'accent'], fertig: ['Fertig', 'ok'], fehler: ['Fehler', 'danger'], abgebrochen: ['Abgebrochen', ''] };

const badge = (map, key) => h('span', { class: 'badge ' + ((map[key] || [])[1] || '') }, (map[key] || [key])[0]);
const field = (label, input) => h('label', { class: 'field' }, label, input);
const panel = (title, ...c) => h('section', { class: 'panel' }, title ? h('h2', null, title) : null, ...c);
const head = (title, sub, ...actions) => h('div', { class: 'head' }, h('div', null, h('h1', null, title), sub ? h('div', { class: 'sub' }, sub) : null), h('div', { class: 'row no-print' }, ...actions));
const img = (url, cls, alt = '') => h('img', { src: apiUrl(url), class: cls, alt, loading: 'lazy' });

// Warnungen zum Drucker: Fehler direkt vom Gerät und der eigene Zähler für Papier und Farbband
function printerAlerts(st, sup) {
  const out = [];
  const box = (kind, title, text) => h('div', { class: 'panel note-' + kind, role: 'alert' }, h('b', null, title), text ? h('span', { class: 'small' }, text) : null);
  if (st && st.configured) for (const p of st.problems) out.push(box('danger', 'Der Drucker braucht Hilfe', p.text));
  if (sup && sup.set && sup.setLeft === 0) out.push(box('danger', 'Das Set ist laut Zähler aufgebraucht', 'Neues Papier und Farbband einlegen, dann unter „Drucker“ den Zähler zurücksetzen.'));
  else if (sup && sup.cassette && sup.cassetteLeft === 0) out.push(box('danger', 'Die Farbkassette ist laut Zähler leer', 'Farbkassette wechseln, dann unter „Drucker“ den Zähler zurücksetzen.'));
  else if (sup && (sup.setWarn || sup.cassetteWarn)) out.push(box('warn', 'Verbrauchsmaterial geht zur Neige',
    `Noch etwa ${Math.min(sup.set ? sup.setLeft : Infinity, sup.cassette ? sup.cassetteLeft : Infinity)} Abzüge, bis ${sup.cassette && (!sup.set || sup.cassetteLeft <= sup.setLeft) ? 'die Farbkassette' : 'das Set'} leer ist. Ersatz bereitlegen.`));
  return out;
}

// Hinweis, wenn der Speicher des Datenordners knapp wird
function diskAlert(d) {
  if (!d || !d.known || !d.level) return null;
  return h('div', { class: 'panel note-' + (d.level === 2 ? 'danger' : 'warn'), role: 'alert' },
    h('b', null, d.level === 2 ? 'Der Speicher ist fast voll' : 'Der Speicherplatz wird knapp'),
    h('span', { class: 'small' }, `Noch ${d.freeText} von ${d.totalText} frei (${String(d.freePct).replace('.', ',')} %). Alte Fotos als ZIP sichern und löschen oder der VM mehr Speicher geben. Ist der Speicher voll, können keine neuen Fotos mehr gespeichert werden.`));
}

export default async function admin(root, { match }) {
  let me;
  try { me = await get('/admin/me'); } catch { location.hash = '#/anmelden'; return; }
  const isAdmin = me.role === 'admin';
  const pages = PAGES.filter((p) => isAdmin || !p[2]);
  let page = match[1] || 'uebersicht';
  if (!pages.some((p) => p[0] === page)) page = 'uebersicht';

  let timer = null;
  let alive = true;
  let undoPreview = null; // nicht gespeicherte Vorschau des Aussehens beim Verlassen zurücknehmen
  const main = h('main', { class: 'main' }, h('div', { class: 'spinner' }));

  async function logout() {
    try {
      const r = await post('/auth/logout');
      location.href = me.name === 'Notfall-Admin' ? '/' : r.logoutUrl || '/';
    } catch { location.hash = '#/'; }
  }

  mount(root, h('div', { class: 'admin' },
    h('nav', { class: 'side', 'aria-label': 'Admin' },
      h('a', { class: 'brand', href: '#/' }, logo(), h('span', null, 'Fotobox', h('small', null, isAdmin ? 'Verwaltung' : 'Helfer'))),
      pages.map(([id, label]) => h('a', { class: 'nav' + (id === page ? ' active' : ''), href: `#/admin/${id}`, 'aria-current': id === page ? 'page' : null }, label)),
      h('div', { class: 'foot' }, h('span', null, me.name), h('button', { onclick: logout }, 'Abmelden'), legalLinks('no-print'))),
    main));

  // Fehler einheitlich melden
  const run = async (fn, okText) => {
    try { const r = await fn(); if (okText) toast(okText); return r; } catch (e) { toast(e.message, true); return undefined; }
  };
  const show = (...c) => { if (alive) mount(main, ...c); };

  // ============ Übersicht ============
  async function uebersicht() {
    const s = await get('/admin/stats');
    const c = s.counts;
    const p = s.party;
    const kpi = (l, v, sub) => h('div', { class: 'kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, String(v)), h('div', { class: 's' }, sub));
    const pr = s.printer;
    const hasProblem = s.printerStatus.configured && s.printerStatus.problems.length;
    const prState = hasProblem ? ['Störung', 'danger'] : !pr.name ? ['Kein Drucker eingerichtet', 'danger'] : pr.paused ? ['Pausiert', 'warn'] : !pr.enabled ? ['Angehalten', 'danger'] : pr.state === 'printing' ? ['Druckt', 'accent'] : ['Bereit', 'ok'];
    show(
      head('Übersicht', p ? `${p.name} · ${p.dateLabel}` : 'Keine Party aktiv',
        p && isAdmin ? h('button', { class: 'btn ' + (p.guestOpen ? 'btn-danger' : 'btn-primary'), onclick: async () => {
          if (p.guestOpen && !(await confirmBox('Gäste-Zugang sperren? Handys der Gäste können dann nichts mehr hochladen oder drucken.', 'Sperren', true))) return;
          await run(() => patch(`/admin/parties/${p.id}`, { guestOpen: !p.guestOpen }), p.guestOpen ? 'Gäste-Zugang gesperrt.' : 'Gäste-Zugang geöffnet.');
          refresh();
        } }, p.guestOpen ? 'Gäste-Zugang sperren' : 'Gäste-Zugang öffnen') : null,
        isAdmin ? h('a', { class: 'btn btn-ghost', href: '#/admin/party' }, 'QR-Aushang') : null),
      p && !p.open ? h('div', { class: 'panel note-warn' }, h('b', null, 'Der Gäste-Zugang ist gerade geschlossen.'), h('span', { class: 'small muted' }, 'Gesperrt oder außerhalb des Zeitfensters. Die Box am Tablet funktioniert weiter.')) : null,
      diskAlert(s.disk),
      s.nextcloud && s.nextcloud.enabled && (s.nextcloud.failed || s.nextcloud.lastError) ? h('div', { class: 'panel note-warn', role: 'alert' }, h('b', null, 'Die Sicherung in die Nextcloud hängt'), h('span', { class: 'small' }, `${s.nextcloud.lastError || 'Einige Fotos konnten nicht hochgeladen werden.'} ${s.nextcloud.waiting + s.nextcloud.failed} Fotos warten. Die Fotobox versucht es von selbst erneut, Details unter „Einstellungen“.`)) : null,
      printerAlerts(s.printerStatus, s.supplies),
      h('div', { class: 'kpis' },
        kpi('Fotos', c.photos, `${c.photosBox} Box · ${c.photosGast} Gäste`),
        kpi('Abzüge gedruckt', c.prints, `${s.queue.length} in der Warteschlange`),
        kpi('Mails verschickt', c.mailsSent, `${c.mailsQueued} warten${c.mailsFailed ? ` · ${c.mailsFailed} fehlgeschlagen` : ''}`),
        kpi('Geräte (letzte Stunde)', c.devicesBox + c.devicesGast, `${c.devicesBox} Box · ${c.devicesGast} Gäste · ${c.rejected} abgewiesen`)),
      h('div', { class: 'cols' },
        panel(null,
          h('div', { class: 'panel-head' }, h('h2', null, 'Drucker'), h('span', { class: 'badge ' + prState[1] }, prState[0])),
          h('div', { class: 'small muted' }, pr.name ? [`Aktiv: ${pr.name}`, s.supplies.cassette ? `noch ${s.supplies.cassetteLeft} Abzüge mit dieser Farbkassette` : null, s.supplies.set ? `${s.supplies.setLeft} im Set` : null].filter(Boolean).join(' · ') : 'Unter „Drucker“ einen Drucker einrichten.'),
          isAdmin ? h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post('/admin/printing/pause', { paused: !pr.paused }), pr.paused ? 'Druck läuft wieder.' : 'Druck pausiert.'); refresh(); } }, pr.paused ? 'Druck fortsetzen' : 'Druck pausieren'),
            h('a', { class: 'btn btn-ghost btn-sm', href: '#/admin/drucker' }, 'Drucker verwalten')) : null,
          h('h2', { style: { marginTop: '6px' } }, 'Warteschlange'),
          s.queue.length ? s.queue.map((j) => jobRow(j, refresh)) : h('div', { class: 'small muted' }, 'Keine offenen Druckaufträge.')),
        panel('Letzte Aktivität',
          s.activity.length ? s.activity.map((e) => h('div', { class: 'list-row' },
            h('span', { class: 'small muted', style: { flex: '0 0 44px' } }, fmtTime(e.at)), badge(ACTIONS, e.action),
            h('span', { style: { minWidth: 0 } }, h('b', null, e.actor || ''), e.detail ? ` · ${e.detail}` : ''))) : h('div', { class: 'small muted' }, 'Noch nichts passiert.'),
          isAdmin ? h('a', { href: '#/admin/protokoll', class: 'small', style: { fontWeight: 600 } }, 'Ganzes Protokoll') : null)),
      panel(null,
        h('div', { class: 'panel-head' }, h('h2', null, 'Neueste Fotos'), h('a', { href: '#/admin/fotos', class: 'small', style: { fontWeight: 600 } }, 'Alle Fotos')),
        s.latest.length ? h('div', { class: 'thumbs' }, s.latest.map((x) => h('a', { class: 'thumb', href: '#/admin/fotos' }, img(x.thumbUrl, '', `Foto ${photoNo(x.no)}`), h('div', { class: 'meta' }, h('b', null, photoNo(x.no))))))
          : h('div', { class: 'small muted' }, 'Noch keine Fotos.')));
  }

  function jobRow(j, reload) {
    return h('div', { class: 'list-row' },
      j.thumbUrl ? img(j.thumbUrl, 'mini') : h('div', { class: 'mini' }),
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', null, j.photoNo ? photoNo(j.photoNo) : 'Testdruck', ` · ${j.copies}×`), h('div', { class: 'small muted' }, `${j.requestedBy || ''} · ${fmtTime(j.createdAt)}`)),
      badge(JOB, j.status),
      isAdmin && j.status === 'freigabe' ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { await run(() => post(`/admin/print-jobs/${j.id}/approve`), 'Freigegeben.'); reload(); } }, 'Freigeben') : null,
      isAdmin && ['freigabe', 'wartet', 'druckt'].includes(j.status) ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post(`/admin/print-jobs/${j.id}/cancel`), 'Abgebrochen.'); reload(); } }, 'Abbrechen') : null);
  }

  // ============ Fotos ============
  async function fotos() {
    let filter = '';
    let selected = null;
    let items = [];
    const grid = h('div', { class: 'thumbs' });
    const chips = h('div', { class: 'row', role: 'group', 'aria-label': 'Filter' });
    const detail = h('aside', { class: 'panel detail' }, h('div', { class: 'small muted' }, 'Foto anklicken, um es groß zu sehen und nachzudrucken.'));
    const more = h('button', { class: 'btn btn-ghost', hidden: true, onclick: () => load(true) }, 'Mehr laden');

    async function load(append) {
      const r = await run(() => get(`/admin/photos?filter=${filter}&limit=60&offset=${append ? items.length : 0}`));
      if (!r) return;
      items = append ? items.concat(r.items) : r.items;
      more.hidden = r.items.length < 60;
      const cs = r.counts;
      chips.replaceChildren(...[['', `Alle (${cs.alle})`], ['box', `Box (${cs.box})`], ['gast', `Gäste (${cs.gast})`], ['gedruckt', `Gedruckt (${cs.gedruckt})`], ['mail', `Per Mail (${cs.mail})`]]
        .map(([f, l]) => h('button', { class: 'chip' + (filter === f ? ' active' : ''), 'aria-pressed': String(filter === f), onclick: () => { filter = f; load(); } }, l)));
      renderGrid();
    }
    function renderGrid() {
      grid.replaceChildren(...items.map((p) => h('button', { class: 'thumb' + (selected === p.id ? ' sel' : ''), onclick: () => select(p.id) },
        img(p.thumbUrl, '', `Foto ${photoNo(p.no)}`),
        h('div', { class: 'meta' }, h('b', null, photoNo(p.no)), h('span', { class: 'muted' }, `${fmtTime(p.createdAt)}${p.printed ? ` · ${p.printed}× ` : ''}${p.mailed ? ' · Mail' : ''}`)))));
      if (!items.length) grid.replaceChildren(h('div', { class: 'small muted' }, 'Keine Fotos in dieser Ansicht.'));
    }
    async function select(id) {
      selected = id;
      renderGrid();
      const p = await run(() => get(`/admin/photos/${id}`));
      if (!p) return;
      let copies = 1;
      const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Anzahl' });
      const renderSeg = () => seg.replaceChildren(...[1, 2, 3].map((n) => h('button', { class: copies === n ? 'on' : '', 'aria-pressed': String(copies === n), onclick: () => { copies = n; renderSeg(); } }, `${n}×`)));
      renderSeg();
      mount(detail,
        h('div', { class: 'panel-head' }, h('h2', null, `Foto ${photoNo(p.no)}`), h('span', { class: 'badge' }, p.source === 'box' ? 'Box' : p.source === 'gast' ? 'Gast' : 'Admin')),
        h('div', { style: { borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border)' } }, img(p.printUrl, '', `Abzug ${photoNo(p.no)}`)),
        h('dl', { class: 'dl' },
          h('div', null, h('dt', null, 'Aufgenommen'), h('dd', null, fmtDateTime(p.createdAt))),
          h('div', null, h('dt', null, 'Gerät'), h('dd', null, p.deviceName || 'Admin')),
          h('div', null, h('dt', null, 'IP-Adresse'), h('dd', null, p.ip || 'unbekannt')),
          h('div', null, h('dt', null, 'Größe'), h('dd', null, `${p.width} × ${p.height}`))),
        h('div', { class: 'row' }, seg,
          h('button', { class: 'btn btn-primary grow', onclick: async () => { await run(() => post(`/admin/photos/${id}/reprint`, { copies }), `Nachdruck ${copies}× ist in der Warteschlange.`); select(id); } }, icon('print', 18), 'Nachdrucken')),
        h('div', { class: 'row' },
          h('a', { class: 'btn btn-ghost grow', href: apiUrl(p.printDownloadUrl), download: '' }, icon('download', 18), 'Herunterladen'),
          isAdmin ? h('button', { class: 'btn btn-ghost grow', onclick: () => mailTo(id) }, icon('mail', 18), 'Per Mail') : null),
        isAdmin ? h('div', { class: 'row' },
          h('button', { class: 'btn btn-ghost grow', onclick: () => editBanner(p) }, icon('image', 18), 'Banner ändern'),
          p.layout.design === 'ohne' ? null : h('button', { class: 'btn btn-ghost grow', onclick: async () => {
            if (!(await confirmBox(`Banner von Foto ${photoNo(p.no)} entfernen? Der Abzug wird ohne Banner neu erzeugt. Du kannst später wieder eines wählen.`, 'Banner entfernen'))) return;
            const ok = await run(() => patch(`/admin/photos/${id}/layout`, { design: 'ohne' }), 'Banner entfernt.');
            if (ok) { await load(); select(id); }
          } }, 'Banner entfernen')) : null,
        h('div', { class: 'small muted' }, 'Herunterladen: ',
          h('a', { href: apiUrl(p.downloadUrl), download: '' }, 'Original ohne Banner'), ' · ',
          h('a', { href: apiUrl(p.printDownloadUrl), download: '' }, 'Abzug wie gedruckt')),
        isAdmin ? h('button', { class: 'btn btn-danger', onclick: async () => {
          if (!(await confirmBox(`Foto ${photoNo(p.no)} endgültig löschen?`, 'Löschen', true))) return;
          await run(() => del(`/admin/photos/${id}`), 'Foto gelöscht.');
          selected = null;
          mount(detail, h('div', { class: 'small muted' }, 'Foto gelöscht.'));
          load();
        } }, 'Foto löschen') : null,
        h('h2', { style: { marginTop: '4px' } }, 'Verlauf'),
        p.events.map((e) => h('div', { class: 'list-row', style: { padding: '6px 0', fontSize: '13px' } },
          h('span', { class: 'muted', style: { flex: '0 0 44px' } }, fmtTime(e.at)), badge(ACTIONS, e.action), h('span', { style: { minWidth: 0 } }, `${e.actor || ''}${e.detail ? ' · ' + e.detail : ''}`))));
    }
    // Banner nachträglich ändern: derselbe Editor wie an der Box, hier mit allen Designs
    function editBanner(p) {
      const close = () => { editor.stop(); bg.remove(); };
      const editor = createEditor({ layout: p.editor }, p, {
        onSave: async (l) => {
          const ok = await run(() => patch(`/admin/photos/${p.id}/layout`, l), 'Abzug neu erzeugt.');
          if (!ok) return;
          close();
          await load();
          select(p.id);
        },
        onCancel: close,
      });
      const bg = h('div', { class: 'edit-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Banner von Foto ${photoNo(p.no)} ändern` }, editor.el);
      document.body.appendChild(bg);
    }
    async function mailTo(id) {
      const inp = h('input', { class: 'input', type: 'email', placeholder: 'name@beispiel.de', 'aria-label': 'Mailadresse' });
      const ok = await modal('Foto per Mail schicken', inp, [{ label: 'Abbrechen', value: false }, { label: 'Senden', value: true, class: 'btn-primary' }]);
      if (ok && inp.value.trim()) { await run(() => post(`/admin/photos/${id}/mail`, { to: inp.value.trim() }), 'Mail ist in der Warteschlange.'); select(id); }
    }

    show(
      head('Fotos', 'Ansehen, nachdrucken, herunterladen.',
        isAdmin ? h('a', { class: 'btn btn-ghost', href: apiUrl('/api/v1/admin/photos-export.zip') }, icon('download', 18), 'Alle als ZIP') : null),
      h('div', { class: 'split' }, h('div', { class: 'grow' }, chips, grid, more), detail));
    await load();
  }

  // ============ Protokoll ============
  async function protokoll() {
    let rows = [];
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Gerät, IP, Fotonummer …', 'aria-label': 'Suche', style: { maxWidth: '320px' } });
    const act = h('select', { class: 'input', 'aria-label': 'Aktion', style: { maxWidth: '220px' } }, h('option', { value: '' }, 'Alle Aktionen'), Object.entries(ACTIONS).map(([k, v]) => h('option', { value: k }, v[0])));
    const body = h('tbody');
    const more = h('button', { class: 'btn btn-ghost', hidden: true, onclick: () => load(true) }, 'Mehr laden');
    const csv = h('a', { class: 'btn btn-ghost', href: '#' }, icon('download', 18), 'CSV exportieren');
    const qs = () => `q=${encodeURIComponent(q.value.trim())}&action=${encodeURIComponent(act.value)}`;
    async function load(append) {
      const r = await run(() => get(`/admin/log?${qs()}&limit=100&offset=${append ? rows.length : 0}`));
      if (!r) return;
      rows = append ? rows.concat(r) : r;
      more.hidden = r.length < 100;
      csv.href = apiUrl(`/api/v1/admin/log.csv?${qs()}`);
      body.replaceChildren(...rows.map((e) => h('tr', null,
        h('td', { class: 'num' }, fmtDateTime(e.at)), h('td', null, e.actor || ''), h('td', null, badge(ACTIONS, e.action)),
        h('td', { class: 'num' }, e.photoNo ? photoNo(e.photoNo) : ''), h('td', null, e.detail || ''), h('td', { class: 'num' }, e.ip || ''))));
      if (!rows.length) body.replaceChildren(h('tr', null, h('td', { colspan: 6, class: 'muted' }, 'Keine Einträge.')));
    }
    let t;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load(), 300); });
    act.addEventListener('change', () => load());
    show(
      head('Protokoll', 'Welches Gerät hat wann welches Foto angefragt. Mailadressen stehen hier nur gekürzt, IP-Adressen werden nach 7 Tagen gekürzt.', csv),
      h('div', { class: 'row' }, q, act),
      h('div', { class: 'table-wrap' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, ['Zeit', 'Gerät', 'Aktion', 'Foto', 'Details', 'IP'].map((x) => h('th', { scope: 'col' }, x)))), body)),
      more);
    await load();
  }

  // ============ Geräte ============
  async function geraete() {
    const list = await get('/admin/devices');
    const codeBox = h('div', { 'aria-live': 'polite' });
    async function newCode() {
      const r = await run(() => post('/admin/pairing-codes'));
      if (r) mount(codeBox, h('div', { class: 'code-big' }, r.code.slice(0, 3) + ' ' + r.code.slice(3)), h('div', { class: 'small muted' }, `Gültig bis ${fmtTime(r.expiresAt)}, nur einmal. Am Tablet die Box-Ansicht öffnen und den Code eintippen.`));
    }
    async function rename(d) {
      const inp = h('input', { class: 'input', value: d.name, 'aria-label': 'Name' });
      const ok = await modal('Gerät umbenennen', inp, [{ label: 'Abbrechen', value: false }, { label: 'Speichern', value: true, class: 'btn-primary' }]);
      if (ok) { await run(() => patch(`/admin/devices/${d.id}`, { name: inp.value })); refresh(); }
    }
    async function dropNick(d) {
      if (!(await confirmBox(`Den Namen „${d.nick}“ entfernen? Das Gerät heißt dann wieder „${d.name}“.`, 'Entfernen', true))) return;
      await run(() => patch(`/admin/devices/${d.id}`, { nick: '' }), 'Name entfernt.');
      refresh();
    }
    show(
      head('Geräte', 'Box-Tablets und die Handys der Gäste. Gäste dürfen sich freiwillig einen Namen geben, er ist nur hier und im Protokoll sichtbar.'),
      panel('Fotobox-Tablet koppeln',
        h('p', { class: 'small muted' }, 'Ein Tablet darf erst als Fotobox arbeiten, wenn es einmal mit einem Code gekoppelt wurde.'),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', onclick: newCode }, 'Kopplungscode erzeugen')), codeBox),
      h('div', { class: 'table-wrap' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, ['Gerät', 'Art', 'Zuletzt aktiv', 'Fotos', 'Abzüge', 'Mails', 'Status', ''].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, list.length ? list.map((d) => h('tr', null,
          h('td', null, h('b', null, d.nick || d.name), d.nick ? h('div', { class: 'small muted' }, `Name vom Gast eingegeben · ${d.name}`) : null, h('div', { class: 'small muted', style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${d.lastIp || ''} · ${d.userAgent || ''}`)),
          h('td', null, h('span', { class: 'badge ' + (d.kind === 'box' ? 'accent' : '') }, d.kind === 'box' ? 'Box' : 'Gast')),
          h('td', { class: 'num' }, ago(d.lastSeen)), h('td', { class: 'num' }, d.photos), h('td', { class: 'num' }, d.printsUsed), h('td', { class: 'num' }, d.mailsUsed),
          h('td', null, d.blocked ? h('span', { class: 'badge danger' }, 'Gesperrt') : h('span', { class: 'badge ok' }, 'Aktiv')),
          h('td', null, h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
            h('button', { class: 'btn btn-ghost btn-sm', onclick: () => rename(d) }, 'Name'),
            d.nick ? h('button', { class: 'btn btn-ghost btn-sm', title: 'Vom Gast eingegebenen Namen entfernen', onclick: () => dropNick(d) }, 'Gast-Name entfernen') : null,
            d.kind === 'gast' ? h('button', { class: 'btn btn-ghost btn-sm', title: 'Druck- und Mail-Zähler auf 0 setzen', onclick: async () => { await run(() => patch(`/admin/devices/${d.id}`, { resetLimits: true }), 'Limits zurückgesetzt.'); refresh(); } }, 'Limits zurücksetzen') : null,
            h('button', { class: 'btn btn-sm ' + (d.blocked ? 'btn-ghost' : 'btn-danger'), onclick: async () => { await run(() => patch(`/admin/devices/${d.id}`, { blocked: !d.blocked })); refresh(); } }, d.blocked ? 'Entsperren' : 'Sperren')))))
          : h('tr', null, h('td', { colspan: 8, class: 'muted' }, 'Noch keine Geräte.'))))));
  }

  // ============ Drucker ============
  async function drucker() {
    const [pr, jobs] = await Promise.all([get('/admin/printers'), get('/admin/print-jobs?all=1')]);
    const active = pr.activePrinter || (pr.printers.find((x) => x.isDefault) || {}).name;
    const found = h('div', { 'aria-live': 'polite' });

    async function search() {
      mount(found, h('div', { class: 'row small muted' }, h('div', { class: 'spinner', style: { width: '24px', height: '24px' } }), 'Suche nach angeschlossenen Druckern …'));
      const r = await run(() => get('/admin/printers/discover'));
      if (!r) return mount(found);
      if (!r.devices.length) return mount(found, h('div', { class: 'small muted' }, 'Kein Drucker gefunden. Ist er eingeschaltet und per USB am Server?'));
      const dev = h('select', { class: 'input' }, r.devices.map((d) => h('option', { value: d.uri }, d.info || d.uri)));
      const drv = h('select', { class: 'input' }, r.drivers.map((d) => h('option', { value: d.model }, d.name)));
      const name = h('input', { class: 'input', value: 'selphy', pattern: '[A-Za-z0-9_-]+' });
      mount(found, h('div', { class: 'form-grid' }, field('Gefundenes Gerät', dev), field('Treiber', drv), field('Name', name)),
        r.drivers.length ? null : h('div', { class: 'small', style: { color: 'var(--danger)' } }, 'Kein passender Treiber gefunden. Paket „printer-driver-gutenprint“ installieren (siehe Anleitung).'),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', disabled: !r.drivers.length, onclick: async () => {
          const ok = await run(() => post('/admin/printers', { name: name.value.trim(), uri: dev.value, model: drv.value }), 'Drucker hinzugefügt.');
          if (ok) refresh();
        } }, 'Drucker hinzufügen')));
    }

    const st = pr.status;
    const MEDIA = { jpn_hagaki_100x148mm: 'Postkarte 100 × 148 mm', 'na_index-4x6_4x6in': 'Foto 10 × 15 cm', iso_a4_210x297mm: 'A4', iso_a5_148x210mm: 'A5', iso_a6_105x148mm: 'A6', 'na_letter_8.5x11in': 'US Letter', 'na_5x7_5x7in': 'Foto 13 × 18 cm', 'oe_photo-l_3.5x5in': 'Foto 9 × 13 cm' };
    const mediaLabel = (m) => (MEDIA[m] ? `${MEDIA[m]} (${m})` : m);
    const meter = (id, label, left, cap, warn, what, btn) => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      h('div', { class: 'panel-head' }, h('b', null, label), h('span', { class: 'badge ' + (left === 0 ? 'danger' : warn ? 'warn' : 'ok') }, `noch ${left} von ${cap}`)),
      h('div', { role: 'img', 'aria-label': `${label}: noch ${left} von ${cap}`, style: { height: '10px', borderRadius: '5px', background: 'var(--surface-2)', overflow: 'hidden' } },
        h('div', { style: { height: '100%', width: `${cap ? Math.round((left / cap) * 100) : 0}%`, background: left === 0 ? '#B42318' : warn ? '#D97706' : '#15803D' } })),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
        if (!(await confirmBox(`${btn}? Der Zähler steht danach wieder auf ${cap}.`, 'Zurücksetzen'))) return;
        await run(() => post('/admin/supplies/reset', { what, id }), 'Zähler zurückgesetzt.'); refresh();
      } }, btn)));

    // Eine Karte pro Drucker: Adresse, Papierformat und Zähler gehören zum jeweiligen Drucker
    function printerCard(p) {
      const isActive = p.id === pr.activePrinterId;
      const sup = p.supplies;
      const badge = !isActive ? ['Bereitgehalten', ''] : !st.reachable ? ['Nicht erreichbar', 'danger'] : st.problems.length ? ['Störung', 'danger'] : st.state === 'printing' ? ['Druckt', 'accent'] : ['Bereit', 'ok'];
      const name = h('input', { class: 'input', value: p.name, maxlength: 40 });
      const host = h('input', { class: 'input', value: p.uri, autocomplete: 'off', spellcheck: 'false' });
      const list = isActive ? (st.queue.mediaList || []) : [];
      const media = list.length
        ? h('select', { class: 'input' }, h('option', { value: '' }, 'Automatisch (Postkarte, sonst Standard des Druckers)'),
            [...new Set([p.media, ...list].filter(Boolean))].map((m) => h('option', { value: m, selected: m === p.media }, mediaLabel(m))))
        : h('input', { class: 'input', value: p.media, placeholder: 'leer = automatisch', autocomplete: 'off', spellcheck: 'false' });
      const scaling = h('select', { class: 'input' }, [['', 'Automatisch'], ['fit', 'Ganzes Foto einpassen (mit Rand)'], ['fill', 'Blatt füllen (Foto wird beschnitten)']].map(([v, t]) => h('option', { value: v, selected: v === p.scaling }, t)));
      const setCap = h('input', { class: 'input', type: 'number', min: 0, value: p.setCapacity });
      const casCap = h('input', { class: 'input', type: 'number', min: 0, value: p.cassetteCapacity });
      const save = async () => {
        const body = { name: name.value, media: media.value.trim(), scaling: scaling.value, setCapacity: setCap.value, cassetteCapacity: casCap.value };
        if (host.value.trim() !== p.uri) body.host = host.value.trim();
        if (await run(() => put(`/admin/printers/ipp/${p.id}`, body), 'Drucker gespeichert.')) refresh();
      };
      return h('section', { class: 'panel printer-card' + (isActive ? ' active' : '') },
        h('div', { class: 'panel-head' }, h('h2', null, p.name),
          h('div', { class: 'row' }, isActive ? h('span', { class: 'badge accent' }, 'Fotobox-Drucker') : null, h('span', { class: 'badge ' + badge[1] }, badge[0]))),
        isActive ? h('dl', { class: 'dl' },
          h('div', null, h('dt', null, 'Modell'), h('dd', null, st.model || 'unbekannt')),
          h('div', null, h('dt', null, 'Druckt auf'), h('dd', null, st.queue.pageSize ? mediaLabel(st.queue.pageSize) : 'Standard des Druckers')),
          h('div', null, h('dt', null, 'Zuletzt geprüft'), h('dd', null, st.checkedAt ? fmtTime(st.checkedAt) : 'noch nicht')),
          h('div', null, h('dt', null, 'Meldung des Druckers'), h('dd', null, st.problems.length ? st.problems.map((x) => x.text).join(' ') : st.message || 'keine'))) : null,
        isActive && st.queue.error ? h('div', { class: 'small', style: { color: 'var(--danger)' } }, `Der Drucker ist noch nicht bereit: ${st.queue.error}`) : null,
        isActive && st.queue.mediaUnknown ? h('div', { class: 'small', style: { color: 'var(--danger)' } }, `Das eingestellte Papierformat „${p.media}“ kennt dieser Drucker nicht. Bitte eines aus der Liste wählen.`) : null,
        h('div', { class: 'form-grid' }, field('Name', name), field('Adresse', host), field('Papierformat', media), field('Skalierung', scaling),
          field('Abzüge pro Set (0 = nicht zählen)', setCap), field('Abzüge pro Farbkassette (0 = keine)', casCap)),
        p.uri.startsWith('ipps://') ? h('p', { class: 'small muted', style: { wordBreak: 'break-all' } },
          p.tlsFingerprint ? `Verschlüsselte Verbindung. Gemerktes Zertifikat (SHA-256): ${p.tlsFingerprint}` : 'Verschlüsselte Verbindung. Das Zertifikat wird beim nächsten Kontakt gemerkt.') : null,
        !isActive && !p.media ? h('p', { class: 'small muted' }, 'Die Liste der Papierformate erscheint, sobald dieser Drucker der Fotobox-Drucker ist.') : null,
        sup.cassette ? meter(p.id, 'Farbkassette', sup.cassetteLeft, sup.cassetteCapacity, sup.cassetteWarn, 'kassette', 'Farbkassette gewechselt') : null,
        sup.set ? meter(p.id, 'Set (Papier und Farbe)', sup.setLeft, sup.setCapacity, sup.setWarn, 'set', 'Neues Set angefangen') : null,
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-ghost btn-sm', onclick: save }, 'Speichern'),
          p.tlsFingerprint ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
            if (!(await confirmBox('Neues Zertifikat übernehmen? Nur nötig, wenn der Drucker zurückgesetzt wurde oder ein neues Zertifikat bekommen hat. Die Fotobox merkt sich dann das Zertifikat, das der Drucker beim nächsten Kontakt zeigt.', 'Übernehmen'))) return;
            if (await run(() => put(`/admin/printers/ipp/${p.id}`, { repin: true }), 'Das nächste Zertifikat wird übernommen.')) refresh();
          } }, 'Neues Zertifikat übernehmen') : null,
          !isActive ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { if (await run(() => post(`/admin/printers/ipp/${p.id}/activate`), `${p.name} ist jetzt der Fotobox-Drucker.`)) refresh(); } }, 'Als Fotobox-Drucker wählen') : null,
          !isActive ? h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
            if (!(await confirmBox(`Drucker „${p.name}“ entfernen?`, 'Entfernen', true))) return;
            if (await run(() => del(`/admin/printers/ipp/${p.id}`), 'Drucker entfernt.')) refresh();
          } }, 'Entfernen') : null));
    }

    const newName = h('input', { class: 'input', placeholder: 'z. B. Epson ET-2720', maxlength: 40, id: 'prname' });
    const newHost = h('input', { class: 'input', placeholder: 'z. B. 192.168.1.50', autocomplete: 'off', id: 'prhost' });
    const addBtn = h('button', { class: 'btn btn-primary', onclick: async () => {
      addBtn.disabled = true;
      const body = { host: newHost.value.trim() };
      if (newName.value.trim()) body.name = newName.value.trim();
      const r = await run(() => post('/admin/printers/ipp', body), 'Drucker angelegt.');
      addBtn.disabled = false;
      if (r) refresh();
    } }, 'Drucker hinzufügen');
    const ipp = pr.ippPrinters || [];

    show(
      head('Drucker', 'Die Fotobox schickt die Fotos direkt per IPP an den aktiven Drucker im WLAN, ein Treiber ist nicht nötig.',
        h('button', { class: 'btn btn-ghost', onclick: async () => { await run(() => post('/admin/printing/pause', { paused: !pr.paused }), pr.paused ? 'Druck läuft wieder.' : 'Druck pausiert.'); refresh(); } }, pr.paused ? 'Druck fortsetzen' : 'Druck pausieren'),
        h('button', { class: 'btn btn-primary', onclick: async () => { await run(() => post('/admin/printers/test'), 'Testdruck ist in der Warteschlange.'); refresh(); } }, icon('print', 18), 'Testdruck')),
      pr.paused ? h('div', { class: 'panel note-warn' }, h('b', null, 'Der Druck ist pausiert.'), h('span', { class: 'small muted' }, 'Aufträge werden gesammelt und erst nach „Druck fortsetzen“ gedruckt, zum Beispiel beim Papierwechsel.')) : null,
      printerAlerts(st, null),
      h('div', { class: 'cols' },
        ipp.map(printerCard),
        ipp.length >= (pr.maxPrinters || 8) ? null : panel(ipp.length ? 'Weiteren Drucker hinzufügen' : 'Drucker hinzufügen',
          h('p', { class: 'small muted' }, 'Der Drucker muss im WLAN sein und AirPrint oder IPP beherrschen. Am besten im Router eine feste Adresse vergeben. Die Fotobox prüft beim Anlegen, ob der Drucker antwortet und Fotos annimmt. Verlangt er eine verschlüsselte Verbindung, stellt sie von selbst darauf um.'),
          h('div', { class: 'form-grid' }, field('Name', newName), field('IP-Adresse', newHost)),
          h('div', { class: 'row' }, addBtn),
          h('p', { class: 'small muted' }, 'Der SELPHY meldet keinen Füllstand, deshalb zählt die Fotobox dort jeden Abzug mit (Set RP-108: 108 Abzüge, Farbkassette 54). Bei Tintendruckern den Zähler auf 0 lassen.'))),
      st.mode === 'cups' && !ipp.length && (pr.supplies.set || pr.supplies.cassette) ? panel('Papier und Farbe',
        pr.supplies.cassette ? meter('', 'Farbkassette', pr.supplies.cassetteLeft, pr.supplies.cassetteCapacity, pr.supplies.cassetteWarn, 'kassette', 'Farbkassette gewechselt') : null,
        pr.supplies.set ? meter('', 'Set (Papier und Farbe)', pr.supplies.setLeft, pr.supplies.setCapacity, pr.supplies.setWarn, 'set', 'Neues Set angefangen') : null) : null,
      st.mode !== 'cups' ? null : h('div', { class: 'cols' },
        pr.printers.length ? pr.printers.map((p) => h('section', { class: 'panel printer-card' + (p.name === active ? ' active' : '') },
          h('div', { class: 'panel-head' }, h('h2', null, p.name),
            h('div', { class: 'row' }, p.name === active ? h('span', { class: 'badge accent' }, 'Fotobox-Drucker') : null,
              h('span', { class: 'badge ' + (!p.enabled ? 'danger' : p.state === 'printing' ? 'accent' : 'ok') }, !p.enabled ? 'Angehalten' : p.state === 'printing' ? 'Druckt' : 'Bereit'))),
          h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, p.uri || 'Adresse unbekannt'),
          !p.enabled ? h('div', { class: 'small' }, 'CUPS hat die Warteschlange angehalten. Problem am Drucker beheben, dann „Wieder starten“.') : null,
          h('div', { class: 'row' },
            p.name !== active ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { await run(() => post(`/admin/printers/${encodeURIComponent(p.name)}/activate`), `${p.name} ist jetzt der Fotobox-Drucker.`); refresh(); } }, 'Als Fotobox-Drucker wählen') : null,
            !p.enabled ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post(`/admin/printers/${encodeURIComponent(p.name)}/enable`), 'Drucker gestartet.'); refresh(); } }, 'Wieder starten') : null,
            h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
              if (!(await confirmBox(`Drucker „${p.name}“ entfernen?`, 'Entfernen', true))) return;
              await run(() => del(`/admin/printers/${encodeURIComponent(p.name)}`), 'Drucker entfernt.'); refresh();
            } }, 'Entfernen'))))
          : panel('Noch keine Warteschlange', h('div', { class: 'small muted' }, 'Oben die IP-Adresse des SELPHY eintragen und auf „Einrichten“ tippen.')),
        panel('Anderen Drucker hinzufügen (optional)',
          h('p', { class: 'small muted' }, 'Nur nötig, wenn der Drucker nicht über WLAN läuft. Sucht nach Druckern, die per USB am Server hängen.'),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: search }, 'Drucker suchen')), found)),
      panel('Druckaufträge',
        jobs.length ? jobs.slice(0, 40).map((j) => jobRow(j, refresh)) : h('div', { class: 'small muted' }, 'Noch keine Druckaufträge.')));
  }

  // ============ Party & Aushang ============
  const toLocal = (ts) => { if (!ts) return ''; const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
  const fromLocal = (v) => (v ? new Date(v).getTime() : null);

  async function party() {
    const list = await get('/admin/parties');
    const cur = list.find((p) => p.active);
    if (!cur) return show(head('Party & Aushang'), panel('Keine Party aktiv', newPartyForm()));
    const poster = await get(`/admin/parties/${cur.id}/poster`);
    const name = h('input', { class: 'input', value: cur.name, maxlength: 60 });
    const date = h('input', { class: 'input', value: cur.dateFixed || '', maxlength: 30, placeholder: `automatisch: ${cur.dateLabel}` });
    const from = h('input', { class: 'input', type: 'datetime-local', value: toLocal(cur.startsAt) });
    const to = h('input', { class: 'input', type: 'datetime-local', value: toLocal(cur.endsAt) });

    function newPartyForm() {
      const n = h('input', { class: 'input', placeholder: 'z. B. Silvester', maxlength: 60 });
      const d = h('input', { class: 'input', maxlength: 30, placeholder: 'automatisch das aktuelle Datum' });
      return [h('p', { class: 'small muted' }, 'Eine neue Party bekommt einen neuen Code und eine eigene Fotozählung. Die Fotos der alten Party bleiben erhalten.'),
        h('div', { class: 'form-grid' }, field('Name', n), field('Datum (leer = automatisch das aktuelle Datum)', d)),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', onclick: async () => { const ok = await run(() => post('/admin/parties', { name: n.value, dateLabel: d.value }), 'Neue Party angelegt.'); if (ok) refresh(); } }, 'Neue Party starten'))];
    }

    // Aushang mit oder ohne WLAN-Teil. Die Wahl gilt für Vorschau und Druck und bleibt im Browser gemerkt.
    let withWifi = Boolean(poster.wifiQr);
    try { if (localStorage.getItem('fotobox-aushang-wlan') === '0') withWifi = false; } catch { /* ohne Speicher gilt die Vorgabe */ }
    const posterGrid = h('div', { class: 'grid' });
    const wifiBtns = [['Mit WLAN', true], ['Ohne WLAN', false]].map(([label, on]) => h('button', { class: 'btn', type: 'button', onclick: () => {
      withWifi = on;
      try { localStorage.setItem('fotobox-aushang-wlan', on ? '1' : '0'); } catch { /* nicht schlimm */ }
      drawPoster();
    } }, label));
    // Fester Code (führt immer zur aktiven Party) oder der Code dieser einen Party
    const fixed = poster.fixed && poster.fixed.enabled ? poster.fixed : null;
    let useFixed = Boolean(fixed);
    try { if (localStorage.getItem('fotobox-aushang-code') === 'party') useFixed = false; } catch { /* ohne Speicher gilt die Vorgabe */ }
    const codeBtns = [['Fester Code', true], ['Party-Code', false]].map(([label, on]) => h('button', { class: 'btn', type: 'button', onclick: () => {
      useFixed = on;
      try { localStorage.setItem('fotobox-aushang-code', on ? 'fest' : 'party'); } catch { /* nicht schlimm */ }
      drawPoster();
    } }, label));
    const posterTitle = h('div', { style: { fontSize: '20px', color: '#5B6474', marginTop: '6px' } });
    function drawPoster() {
      const wifi = withWifi && poster.wifiQr;
      const fix = useFixed && fixed;
      // Der Aushang mit festem Code bleibt hängen, deshalb steht dort kein Datum und kein Partyname
      posterTitle.textContent = `${cur.name} · ${cur.dateLabel}`;
      posterTitle.hidden = Boolean(fix);
      codeBtns.forEach((b, i) => {
        const active = (i === 0) === Boolean(fix);
        b.className = 'btn ' + (active ? 'btn-primary' : 'btn-ghost');
        b.setAttribute('aria-pressed', String(active));
      });
      posterGrid.replaceChildren(...[
        wifi ? h('div', null, h('div', { class: 'step' }, '1. Ins WLAN'), h('img', { src: poster.wifiQr, alt: 'QR-Code fürs WLAN' }), h('div', { style: { marginTop: '8px' } }, poster.ssid)) : null,
        h('div', null, h('div', { class: 'step' }, wifi ? '2. Fotobox öffnen' : 'Scannen und loslegen'), h('img', { src: fix ? fixed.qr : poster.appQr, alt: 'QR-Code zur Fotobox' }),
          h('div', { style: { marginTop: '8px' } }, 'Code: ', h('b', { style: { letterSpacing: '.08em' } }, fix ? fixed.code : cur.code))),
      ].filter(Boolean));
      wifiBtns.forEach((b, i) => {
        const active = (i === 0) === withWifi;
        b.className = 'btn ' + (active ? 'btn-primary' : 'btn-ghost');
        b.setAttribute('aria-pressed', String(active));
      });
    }
    drawPoster();

    show(
      head('Party & Aushang', `${cur.name} · ${cur.dateLabel}`,
        fixed ? h('div', { class: 'row', role: 'group', 'aria-label': 'Aushang mit festem Code oder Party-Code' }, ...codeBtns) : null,
        poster.wifiQr ? h('div', { class: 'row', role: 'group', 'aria-label': 'Aushang mit oder ohne WLAN' }, ...wifiBtns) : null,
        h('button', { class: 'btn btn-primary', onclick: () => window.print() }, icon('print', 18), 'Aushang drucken')),
      h('section', { class: 'panel poster' },
        h('h1', null, 'Fotobox'),
        posterTitle,
        posterGrid,
        h('p', { style: { marginTop: '24px', fontSize: '18px' } }, 'Foto mit dem eigenen Handy machen, hier ausdrucken, speichern oder per Mail schicken.')),
      h('div', { class: 'cols no-print' },
        panel('Party bearbeiten',
          h('div', { class: 'form-grid' }, field('Name', name), field('Datum (leer = automatisch das aktuelle Datum)', date), field('Gäste-Zugang ab (leer = sofort)', from), field('Gäste-Zugang bis (leer = offen)', to)),
          h('p', { class: 'small muted' }, cur.dateAuto ? `Das Datum auf Aushang und Abzug ist automatisch das aktuelle Datum, heute ${cur.dateLabel}. Nach Mitternacht gilt bis zum Tageswechsel am Morgen noch der Vortag (Uhrzeit unter „Einstellungen“).` : 'Auf Aushang und Abzug steht genau dieser Text. Feld leeren und speichern, dann gilt automatisch das aktuelle Datum.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-primary', onclick: async () => { await run(() => patch(`/admin/parties/${cur.id}`, { name: name.value, dateLabel: date.value, startsAt: fromLocal(from.value), endsAt: fromLocal(to.value) }), 'Gespeichert.'); refresh(); } }, 'Speichern'),
            h('button', { class: 'btn ' + (cur.guestOpen ? 'btn-danger' : 'btn-ghost'), onclick: async () => { await run(() => patch(`/admin/parties/${cur.id}`, { guestOpen: !cur.guestOpen })); refresh(); } }, cur.guestOpen ? 'Gäste-Zugang sperren' : 'Gäste-Zugang öffnen'),
            h('span', { class: 'badge ' + (cur.open ? 'ok' : 'warn') }, cur.open ? 'Gäste-Zugang offen' : 'Gäste-Zugang geschlossen')),
          h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, 'Link im QR-Code: ', cur.joinUrl),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
            if (!(await confirmBox('Neuen Party-Code erzeugen? Der alte QR-Aushang wird ungültig. Bereits verbundene Handys bleiben verbunden.', 'Neuen Code erzeugen', true))) return;
            await run(() => post(`/admin/parties/${cur.id}/rotate-code`), 'Neuer Code erzeugt. Aushang neu drucken.'); refresh();
          } }, 'Neuen Party-Code erzeugen'))),
        panel('Fester Code',
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(fixed), onchange: async (e) => {
            await run(() => put('/admin/fixed-code', { enabled: e.target.checked }), e.target.checked ? 'Fester Code ist an.' : 'Fester Code ist aus.'); refresh();
          } }), h('span', null, 'Fester Code, der immer zur aktiven Party führt')),
          fixed ? [
            h('div', null, 'Code: ', h('b', { style: { letterSpacing: '.08em' } }, fixed.code)),
            h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, 'Link im QR-Code: ', fixed.joinUrl),
            h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: async () => {
              if (!(await confirmBox('Neuen festen Code erzeugen? Der alte Aushang wird ungültig. Bereits verbundene Handys bleiben verbunden.', 'Neuen Code erzeugen', true))) return;
              await run(() => post('/admin/fixed-code/rotate'), 'Neuer fester Code erzeugt. Aushang neu drucken.'); refresh();
            } }, 'Neuen festen Code erzeugen')),
          ] : null),
        panel('Neue Party', newPartyForm())),
      list.length > 1 ? h('div', { class: 'table-wrap no-print' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, ['Party', 'Datum', 'Fotos', 'Status', ''].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, list.map((p) => h('tr', null, h('td', null, h('b', null, p.name)), h('td', null, p.dateLabel), h('td', { class: 'num' }, p.photos),
          h('td', null, p.active ? h('span', { class: 'badge accent' }, 'Aktiv') : h('span', { class: 'badge' }, 'Archiv')),
          h('td', null, p.active ? null : h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => patch(`/admin/parties/${p.id}`, { active: true }), `„${p.name}“ ist jetzt aktiv.`); refresh(); } }, 'Aktivieren'))))))) : null);
  }

  // ============ Einstellungen ============
  async function einstellungen() {
    const s = await get('/admin/settings');
    const num = (v, min = 0) => h('input', { class: 'input', type: 'number', min, value: v });
    const txt = (v, extra = {}) => h('input', { class: 'input', value: v || '', ...extra });
    const chk = (v) => h('input', { type: 'checkbox', checked: !!v });
    const f = {
      maxCopies: num(s.maxCopies, 1), guestPrintLimit: num(s.guestPrintLimit), guestMailLimit: num(s.guestMailLimit), partyPrintLimit: num(s.partyPrintLimit),
      partyMailLimit: num(s.partyMailLimit), maxRecipients: num(s.maxRecipients, 1), retentionDays: num(s.retentionDays),
      boxEnabled: chk(s.boxEnabled !== false),
      dateRollHour: h('input', { class: 'input', type: 'number', min: 0, max: 23, value: s.dateRollHour }),
      approve: chk(s.approveExternalPrints), ipRetentionDays: num(s.ipRetentionDays), logRetentionDays: num(s.logRetentionDays),
      diskWarn: h('input', { class: 'input', type: 'number', min: 0, max: 90, value: s.diskWarnFreePct }), diskCrit: h('input', { class: 'input', type: 'number', min: 0, max: 90, value: s.diskCritFreePct }),
      diskMail: txt(s.diskWarnMail, { type: 'email', placeholder: s.mail.from || 'leer = Absenderadresse' }),
      bannerText: txt(s.bannerText, { maxlength: 80 }),
      bannerMode: h('select', { class: 'input' }, [['party', 'Name und Datum (Vorlage oben)'], ['datum', 'Nur Datum']].map(([v, t]) => h('option', { value: v, selected: s.bannerMode === v }, t))),
      bannerChoice: chk(s.bannerChoice),
      orientation: h('select', { class: 'input' }, [['wahl', 'Gäste wählen selbst'], ['quer', 'Immer Querformat'], ['hoch', 'Immer Hochformat']].map(([v, t]) => h('option', { value: v, selected: s.orientation === v }, t))),
      defaultOrientation: h('select', { class: 'input' }, [['quer', 'Querformat'], ['hoch', 'Hochformat']].map(([v, t]) => h('option', { value: v, selected: s.defaultOrientation === v }, t))),
      supplyWarnAt: num(s.supplyWarnAt), printOptions: txt((s.printOptions || []).join(' '), { autocomplete: 'off', spellcheck: 'false' }),
      ssid: txt(s.wifi.ssid), wpass: txt(s.wifi.password, { autocomplete: 'off' }),
      from: txt(s.mail.from, { type: 'email', placeholder: 'foto@example.org' }), subject: txt(s.mail.subject), text: h('textarea', { class: 'input', rows: 5 }, s.mail.text),
      host: txt(s.mail.host, { placeholder: 'smtp.example.org' }), port: num(s.mail.port, 1), secure: chk(s.mail.secure), user: txt(s.mail.user, { autocomplete: 'off' }),
      pass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: s.mail.passSet ? 'gespeichert, leer lassen = unverändert' : '' }),
      impressum: h('textarea', { class: 'input legal-input', rows: 12, maxlength: 12000, spellcheck: 'true' }, (s.legal && s.legal.impressum) || ''),
      datenschutz: h('textarea', { class: 'input legal-input', rows: 18, maxlength: 12000, spellcheck: 'true', placeholder: 'Leer = die Vorlage der Fotobox wird angezeigt' }, (s.legal && s.legal.datenschutz) || ''),
    };
    // Vorlage in ein Textfeld setzen. Vorhandener Text wird erst nach Rückfrage ersetzt.
    const useTemplate = async (field, text) => {
      if (field.value.trim() && !(await confirmBox('Den vorhandenen Text durch die Vorlage ersetzen?', 'Ersetzen'))) return;
      field.value = text;
      field.focus();
    };
    // Designs: leere Liste in den Einstellungen bedeutet "alle erlaubt"
    const allowed = new Set(s.designs && s.designs.length ? s.designs : s.allDesigns.map((d) => d.id));
    const designBoxes = s.allDesigns.map((d) => ({ d, box: chk(allowed.has(d.id)) }));
    const fallback = s.overlay === false ? 'ohne' : 'klassisch';
    const defaultDesign = h('select', { class: 'input' }, s.allDesigns.map((d) => h('option', { value: d.id, selected: (s.defaultDesign || fallback) === d.id }, `${d.name} (${d.group})`)));
    const designCard = ({ d, box }) => h('label', { class: 'design-card' },
      h('span', { class: 'design-thumb' },
        h('span', { class: 'design-sample', style: { left: `${d.rect.quer.x * 100}%`, top: `${d.rect.quer.y * 100}%`, width: `${d.rect.quer.w * 100}%`, height: `${d.rect.quer.h * 100}%` } }),
        d.id === 'ohne' ? null : h('img', { src: apiUrl(`/api/v1/designs/${d.id}/overlay.png?o=quer&t=${s.bannerMode === 'datum' ? 'datum' : 'party'}&v=${Date.now()}`), alt: '', loading: 'lazy' })),
      h('span', { class: 'check' }, box, h('span', null, d.name)),
      h('span', { class: 'small muted' }, d.group));
    const testTo = h('input', { class: 'input', type: 'email', placeholder: 'deine@adresse.de', 'aria-label': 'Testmail an', style: { maxWidth: '280px' } });
    // Aussehen: Auswahl wirkt sofort als Vorschau auf dieser Seite, gilt für alle aber erst nach „Speichern“
    const ui = { theme: s.uiTheme || 'standard', accent: s.uiAccent || '' };
    const savedUi = { ...ui };
    undoPreview = () => applyUi(savedUi);
    const themeGrid = h('div', { class: 'theme-grid', role: 'radiogroup', 'aria-label': 'Aussehen' });
    const swatches = h('div', { class: 'swatches' });
    const picker = h('input', { class: 'color', type: 'color', 'aria-label': 'Eigene Farbe wählen', oninput: () => { ui.accent = picker.value; renderLook(); } });
    function renderLook() {
      applyUi(ui, { remember: false });
      const preset = THEMES.find((t) => t.id === ui.theme) || THEMES[0];
      picker.value = ui.accent || preset.accent;
      themeGrid.replaceChildren(...THEMES.map((t) => h('label', { class: 'theme-card' + (t.id === ui.theme ? ' on' : '') },
        h('input', { type: 'radio', name: 'uiTheme', value: t.id, checked: t.id === ui.theme, onchange: () => { ui.theme = t.id; renderLook(); } }),
        h('span', { class: 'theme-demo', 'aria-hidden': 'true' }, t.demo.map((bg, i) => h('span', { style: { background: bg } },
          h('i', { style: { background: i || t.id !== 'hell' ? (bg === '#FFFFFF' || bg === '#F6F7F9' ? '#D0D5DD' : '#3B4558') : '#D0D5DD', width: '70%' } }),
          h('b', { style: { background: ui.accent || t.accent, width: '55%', borderRadius: t.id === 'terminal' ? '1px' : '4px' } })))),
        h('b', null, t.name), h('span', { class: 'small muted' }, t.text))));
      swatches.replaceChildren(
        h('button', { type: 'button', class: 'swatch swatch-auto', 'aria-pressed': String(!ui.accent), onclick: () => { ui.accent = ''; renderLook(); } }, 'Farbe der Vorlage'),
        ...ACCENTS.map((c) => h('button', { type: 'button', class: 'swatch', style: { background: c }, 'aria-label': `Akzentfarbe ${c}`, 'aria-pressed': String(ui.accent.toLowerCase() === c.toLowerCase()), onclick: () => { ui.accent = c; renderLook(); } })),
        picker);
    }
    renderLook();
    async function save() {
      const r = await saveAll();
      if (r) { savedUi.theme = r.uiTheme; savedUi.accent = r.uiAccent; applyUi(savedUi); }
      return r;
    }
    async function saveAll() {
      return run(() => put('/admin/settings', {
        maxCopies: f.maxCopies.value, guestPrintLimit: f.guestPrintLimit.value, guestMailLimit: f.guestMailLimit.value, partyPrintLimit: f.partyPrintLimit.value,
        partyMailLimit: f.partyMailLimit.value, maxRecipients: f.maxRecipients.value, retentionDays: f.retentionDays.value,
        boxEnabled: f.boxEnabled.checked, dateRollHour: f.dateRollHour.value,
        diskWarnFreePct: f.diskWarn.value, diskCritFreePct: f.diskCrit.value, diskWarnMail: f.diskMail.value.trim(),
        uiTheme: ui.theme, uiAccent: ui.accent,
        approveExternalPrints: f.approve.checked, ipRetentionDays: f.ipRetentionDays.value, logRetentionDays: f.logRetentionDays.value,
        designs: designBoxes.every((x) => x.box.checked) ? [] : designBoxes.filter((x) => x.box.checked).map((x) => x.d.id),
        defaultDesign: defaultDesign.value, bannerText: f.bannerText.value, bannerMode: f.bannerMode.value, bannerChoice: f.bannerChoice.checked,
        orientation: f.orientation.value, defaultOrientation: f.defaultOrientation.value,
        supplyWarnAt: f.supplyWarnAt.value, printOptions: f.printOptions.value.trim().split(/\s+/).filter(Boolean),
        wifi: { ssid: f.ssid.value, password: f.wpass.value, security: 'WPA' },
        legal: { impressum: f.impressum.value, datenschutz: f.datenschutz.value },
        mail: { from: f.from.value, subject: f.subject.value, text: f.text.value, host: f.host.value, port: f.port.value, secure: f.secure.checked, user: f.user.value, pass: f.pass.value },
      }), 'Einstellungen gespeichert.');
    }
    const cloudPanel = h('section', { class: 'panel' });
    renderCloud(cloudPanel, await get('/admin/nextcloud'));
    // Untermenü: ein Bereich auf einmal. Alle Felder bleiben geladen, „Speichern“ sichert immer alles.
    const sections = [
      ['gaeste', 'Gäste & Box', [
        panel('Limits',
          h('div', { class: 'form-grid' }, field('Abzüge pro Druckauftrag', f.maxCopies), field('Abzüge pro Gäste-Handy', f.guestPrintLimit), field('Mails pro Gäste-Handy', f.guestMailLimit),
            field('Abzüge pro Party (Gäste gesamt)', f.partyPrintLimit), field('Mails pro Party gesamt', f.partyMailLimit), field('Empfänger pro Mail', f.maxRecipients)),
          h('label', { class: 'check' }, f.approve, h('span', null, 'Drucke von Gäste-Handys außerhalb des Heimnetzes erst nach meiner Freigabe drucken')),
          h('p', { class: 'small muted' }, 'Die Box am Tablet hat kein Drucklimit. Ein SELPHY-Set reicht je nach Größe für 36, 54 oder 108 Abzüge.')),
        panel('Box-Ansicht fürs Tablet',
          h('label', { class: 'check' }, f.boxEnabled, h('span', null, 'Box-Ansicht aktiv')),
          h('p', { class: 'small muted' }, 'Ausgeschaltet verschwindet die Box-Ansicht von der Startseite. Gekoppelte Tablets zeigen nur noch einen Hinweis und können keine Fotos aufnehmen, drucken oder verschicken. Die Kopplung bleibt erhalten. Die Gästeseite auf den Handys läuft unverändert weiter.')),
        panel('Gäste-WLAN (für den QR-Aushang)',
          h('div', { class: 'form-grid' }, field('WLAN-Name (SSID)', f.ssid), field('WLAN-Passwort', f.wpass)))]],
      ['abzug', 'Abzug & Druck', [
        panel('Abzug: Banner, Designs und Format',
          h('div', { class: 'form-grid' }, field('Text auf dem Banner ({party} = Name der Party, {datum} = Datum)', f.bannerText), field('Voreingestellter Text', f.bannerMode)),
          h('label', { class: 'check' }, f.bannerChoice, h('span', null, 'Gäste dürfen zwischen „Name und Datum“ und „Nur Datum“ wählen')),
          h('div', { class: 'form-grid' }, field('Voreingestelltes Design', defaultDesign), field('Format', f.orientation), field('Voreingestelltes Format', f.defaultOrientation)),
          h('div', { class: 'small muted' }, 'Diese Designs dürfen Gäste an der Box und am Handy wählen. Jedes Design hat seine eigene Schrift. Die Vorschau zeigt den gespeicherten Bannertext.'),
          h('div', { class: 'design-grid' }, designBoxes.map(designCard)),
          h('div', { class: 'form-grid' }, field('Tageswechsel für das automatische Datum (Uhr, 0 bis 23)', f.dateRollHour)),
          h('p', { class: 'small muted' }, 'Hat eine Party kein festes Datum, steht auf Aushang und Abzug automatisch das aktuelle Datum. Bis zu dieser Uhrzeit zählt noch der Vortag: Bei 5 bekommt ein Foto um 4 Uhr nachts noch das Datum vom Abend davor. Das feste Datum einer Party stellst du unter „Party & Aushang“ ein.')),
        panel('Drucker und Verbrauchsmaterial',
          h('div', { class: 'form-grid' }, field('Warnen ab so vielen verbleibenden Abzügen', f.supplyWarnAt)),
          field('Zusätzliche Druckoptionen für „lp“ (nur ändern, wenn der Ausschnitt nicht passt)', f.printOptions),
          h('p', { class: 'small muted' }, 'Wie viele Abzüge ein Set oder eine Farbkassette schafft, stellst du unter „Drucker“ für jeden Drucker einzeln ein.'))]],
      ['aussehen', 'Aussehen', [
        panel('Aussehen der Oberfläche',
          h('p', { class: 'small muted' }, 'Gilt für die Gästeseite auf den Handys, die Box am Tablet und die Verwaltung. Die Auswahl siehst du hier sofort als Vorschau, für alle gilt sie erst nach „Speichern“. Der Abzug selbst (Banner und Designs) ändert sich dadurch nicht.'),
          themeGrid,
          h('div', { class: 'field' }, 'Akzentfarbe für Knöpfe und Hervorhebungen'), swatches)]],
      ['mail', 'Mail', [
        panel('Mailversand',
          h('div', { class: 'form-grid' }, field('Absender', f.from), field('Betreff', f.subject)),
          field('Text der Mail (Partyname und Datum werden automatisch ergänzt)', f.text),
          h('div', { class: 'form-grid' }, field('SMTP-Server', f.host), field('Port', f.port), field('Benutzer', f.user), field('Passwort', f.pass)),
          h('label', { class: 'check' }, f.secure, h('span', null, 'Direkt verschlüsselt verbinden (Port 465). Bei Port 587 aus lassen.')),
          h('div', { class: 'row' }, testTo, h('button', { class: 'btn btn-ghost', onclick: async () => {
            if (!(await save())) return;
            await run(() => post('/admin/mail/test', { to: testTo.value.trim() }), 'Testmail verschickt.');
          } }, icon('mail', 18), 'Speichern und Testmail senden')))]],
      ['speicher', 'Speicher & Daten', [
        panel('Speicherplatz',
          h('div', { class: 'small' }, s.disk && s.disk.known ? `Gerade frei: ${s.disk.freeText} von ${s.disk.totalText} (${String(s.disk.freePct).replace('.', ',')} %).` : 'Der freie Speicher lässt sich auf diesem System nicht abfragen.'),
          h('div', { class: 'form-grid' },
            field('Warnen, wenn weniger frei ist als (Prozent, 0 = aus)', f.diskWarn),
            field('Dringend warnen, wenn weniger frei ist als (Prozent)', f.diskCrit),
            field('Warnung per Mail an', f.diskMail)),
          h('p', { class: 'small muted' }, 'Die Fotobox prüft alle 10 Minuten. Pro Stufe kommt genau eine Mail, die nächste erst, wenn zwischendurch wieder Platz war. In der Übersicht steht der Hinweis, solange der Speicher knapp ist. Dafür muss unter „Mail“ der Mailversand eingerichtet sein.')),
        panel('Aufbewahrung und Protokoll',
          h('div', { class: 'form-grid' },
            field('Fotos nach so vielen Tagen automatisch löschen (0 = nie)', f.retentionDays),
            field('IP-Adressen im Protokoll nach so vielen Tagen kürzen (0 = nie)', f.ipRetentionDays),
            field('Protokoll und alte Gäste-Geräte nach so vielen Tagen löschen (0 = nie)', f.logRetentionDays)),
          h('p', { class: 'small muted' }, 'Zu jedem Upload steht die IP-Adresse im Protokoll. Sie ist nur hier in der Verwaltung sichtbar, steht nicht im Foto und wird Gästen nie angezeigt. Aufnahmedaten wie Ort und Gerät (EXIF) werden beim Hochladen entfernt.'))]],
      ['nextcloud', 'Nextcloud', [cloudPanel]],
      ['recht', 'Rechtliches', [
        panel('Impressum',
          h('p', { class: 'small muted' }, 'Steht unter „Impressum“ im Fuß jeder Seite. Zeilen, die mit „# “ beginnen, werden Überschriften, eine Leerzeile trennt Absätze. In der Vorlage ersetzt du alles in eckigen Klammern.'),
          f.impressum,
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => useTemplate(f.impressum, s.legalTemplates.impressum) }, 'Vorlage einsetzen'),
            h('a', { class: 'btn btn-ghost', href: '#/impressum', target: '_blank', rel: 'noopener' }, 'Seite ansehen'))),
        panel('Datenschutzerklärung',
          h('p', { class: 'small muted' }, 'Bleibt das Feld leer, zeigt die Fotobox ihre Vorlage. Sie beschreibt, was die Fotobox mit den aktuellen Einstellungen tut (Löschfristen, Nextcloud). Mit „Vorlage einsetzen“ kannst du sie hier anpassen. Die Vorlagen sind eine Starthilfe und keine Rechtsberatung.'),
          f.datenschutz,
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => useTemplate(f.datenschutz, s.legalTemplates.datenschutz) }, 'Vorlage einsetzen'),
            h('a', { class: 'btn btn-ghost', href: '#/datenschutz', target: '_blank', rel: 'noopener' }, 'Seite ansehen')))]],
    ];
    let current = sections[0][0];
    try { const k = sessionStorage.getItem('fotobox-einstellungen'); if (sections.some((x) => x[0] === k)) current = k; } catch { /* dann eben der erste Bereich */ }
    const bodies = sections.map(([id, , list]) => h('div', { class: 'cols' + (list.length === 1 ? ' cols-one' : ''), id: `set-${id}`, role: 'tabpanel', 'aria-labelledby': `tab-${id}` }, list));
    const tabs = sections.map(([id, label]) => h('button', { type: 'button', class: 'subnav-tab', id: `tab-${id}`, role: 'tab', 'aria-controls': `set-${id}`, onclick: () => pick(id) }, label));
    const jump = h('select', { class: 'input subnav-select', 'aria-label': 'Bereich der Einstellungen', onchange: () => pick(jump.value) }, sections.map(([id, label]) => h('option', { value: id }, label)));
    function pick(id) {
      current = id;
      try { sessionStorage.setItem('fotobox-einstellungen', id); } catch { /* nicht schlimm */ }
      sections.forEach(([sid], i) => {
        bodies[i].hidden = sid !== id;
        tabs[i].classList.toggle('on', sid === id);
        tabs[i].setAttribute('aria-selected', String(sid === id));
      });
      jump.value = id;
    }
    pick(current);
    show(
      head('Einstellungen', 'Speichern sichert alle Bereiche auf einmal.', h('button', { class: 'btn btn-primary', onclick: save }, 'Speichern')),
      h('nav', { class: 'subnav', 'aria-label': 'Bereiche der Einstellungen' }, h('div', { class: 'subnav-tabs', role: 'tablist' }, tabs), jump),
      bodies);
  }

  // ---------- Nextcloud: Fotos ohne Banner sichern ----------
  function renderCloud(el, data) {
    const c = data.config;
    const st = data.status;
    const txt = (v, extra = {}) => h('input', { class: 'input', value: v || '', autocomplete: 'off', spellcheck: 'false', ...extra });
    let mode = c.mode;
    const f = {
      enabled: h('input', { type: 'checkbox', checked: c.enabled }),
      url: txt(c.url, { type: 'url', placeholder: 'https://cloud.example.org', inputmode: 'url' }),
      user: txt(c.user, { placeholder: 'Benutzername' }),
      pass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', disabled: c.passFromEnv, placeholder: c.passFromEnv ? 'kommt aus FOTOBOX_NEXTCLOUD_PASS' : c.passSet ? 'gespeichert, leer lassen = unverändert' : 'App-Passwort' }),
      folder: txt(c.folder, { placeholder: 'noch kein Ordner gewählt' }),
      dayFolders: h('input', { type: 'checkbox', checked: c.dayFolders }),
      shareUrl: txt(c.shareUrl, { type: 'url', placeholder: 'https://cloud.example.org/s/…' }),
      sharePass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: c.sharePassSet ? 'gespeichert, leer lassen = unverändert' : 'nur wenn die Freigabe ein Passwort hat' }),
    };
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const browser = h('div', { class: 'folder-browser', hidden: true });
    const say = (text, bad) => { note.textContent = text; note.style.color = bad ? 'var(--danger)' : 'var(--ok)'; };
    const values = () => ({ enabled: f.enabled.checked, mode, url: f.url.value, user: f.user.value, pass: f.pass.value, folder: f.folder.value, dayFolders: f.dayFolders.checked, shareUrl: f.shareUrl.value, sharePass: f.sharePass.value });
    async function saveCloud(quiet) {
      try {
        const r = await put('/admin/nextcloud', values());
        f.pass.value = ''; f.sharePass.value = '';
        // Hinweis im leeren Feld: Es ist etwas gespeichert, angezeigt wird es nie
        const kept = 'gespeichert, leer lassen = unverändert';
        if (r.config.passSet && !r.config.passFromEnv) f.pass.setAttribute('placeholder', kept);
        if (r.config.sharePassSet) f.sharePass.setAttribute('placeholder', kept);
        if (!quiet) toast('Nextcloud gespeichert.');
        return r;
      } catch (e) { say(e.message, true); return null; }
    }
    async function testLogin() {
      say('Prüfe die Anmeldung …');
      if (!(await saveCloud(true))) return false;
      try { const r = await post('/admin/nextcloud/test'); say(r.text); return true; } catch (e) { say(e.message, true); return false; }
    }
    async function browse(p) {
      browser.hidden = false;
      mount(browser, h('div', { class: 'small muted' }, 'Lade Ordner …'));
      let r;
      try { r = await get(`/admin/nextcloud/folders?path=${encodeURIComponent(p)}`); } catch (e) { mount(browser, h('div', { class: 'err' }, e.message)); return; }
      mount(browser,
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('b', { style: { wordBreak: 'break-all' } }, r.path ? `/${r.path}` : 'Alle Ordner'),
          h('div', { class: 'row' },
            r.parent !== null ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => browse(r.parent) }, icon('back', 16), 'Eine Ebene hoch') : null,
            r.path ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => { f.folder.value = r.path; browser.hidden = true; say(`Ordner „${r.path}“ gewählt. Jetzt noch speichern.`); } }, 'Diesen Ordner nehmen') : null,
            h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => { browser.hidden = true; } }, 'Schließen'))),
        r.folders.length ? h('div', { class: 'folder-list' }, r.folders.map((d) => h('button', { type: 'button', class: 'folder-row', onclick: () => browse(d.path) },
          h('span', { class: 'folder-name' }, d.name),
          d.shared ? h('span', { class: 'badge info' }, 'mit dir geteilt') : null,
          d.writable ? null : h('span', { class: 'badge warn' }, 'nur lesen'))))
          : h('div', { class: 'small muted' }, 'Hier gibt es keine Unterordner.'));
    }
    const modeBtn = (id, label) => h('button', { type: 'button', class: mode === id ? 'on' : '', 'aria-pressed': String(mode === id), onclick: () => { mode = id; draw(); } }, label);
    const waiting = st.waiting + st.failed;
    function draw() {
      mount(el,
        h('h2', null, 'Nextcloud: Fotos ohne Banner sichern'),
        h('p', { class: 'small muted' }, 'Jedes neue Foto wird im Hintergrund als Original ohne Banner in deine Nextcloud geladen. Fällt das Internet aus, wartet die Fotobox und holt es nach. Löschst du hier ein Foto, bleibt die Kopie in der Nextcloud liegen.'),
        h('label', { class: 'check' }, f.enabled, h('span', null, 'Fotos in die Nextcloud hochladen')),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Art der Anmeldung' }, modeBtn('user', 'Mit Benutzer'), modeBtn('share', 'Mit Freigabelink')),
        mode === 'user' ? [
          h('div', { class: 'form-grid' }, field('Adresse der Nextcloud', f.url), field('Benutzer', f.user), field('App-Passwort', f.pass)),
          h('p', { class: 'small muted' }, 'Am besten ein eigener Benutzer nur für die Fotobox. Das App-Passwort erzeugst du in der Nextcloud unter Einstellungen, Sicherheit, „Geräte & Sitzungen“. Es wird verschlüsselt gespeichert und nie wieder angezeigt.'),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn btn-ghost', onclick: testLogin }, 'Anmeldung testen'),
            h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { if (await testLogin()) browse(''); } }, 'Ordner auswählen')),
          note, browser,
          h('div', { class: 'form-grid' }, field('Zielordner', f.folder)),
          h('label', { class: 'check' }, f.dayFolders, h('span', null, 'Je Party-Tag einen Unterordner anlegen, zum Beispiel „2026-12-03 Party“ (bis zum Tageswechsel am Morgen zählt der Vortag)')),
        ] : [
          h('div', { class: 'form-grid' }, field('Freigabelink (mit Recht zum Hochladen)', f.shareUrl), field('Passwort der Freigabe', f.sharePass)),
          h('p', { class: 'small muted' }, 'In der Nextcloud den Ordner teilen, „Link teilen“ wählen und „Hochladen erlauben“ oder „Dateiablage“ einstellen. Alle Fotos landen direkt in diesem Ordner, Datum und Party stehen im Dateinamen.'),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: testLogin }, 'Freigabelink testen')),
          note,
        ],
        h('div', { class: 'small' }, c.enabled
          ? `Stand: ${st.done} von ${st.photos} Fotos hochgeladen${waiting ? `, ${waiting} warten` : ''}${st.lastDone ? `, zuletzt ${fmtDateTime(st.lastDone)}` : ''}.`
          : 'Die Sicherung ist ausgeschaltet.'),
        st.lastError ? h('div', { class: 'err' }, `Letzter Fehler: ${st.lastError}`) : null,
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => { if (await saveCloud()) renderCloud(el, await get('/admin/nextcloud')); } }, 'Nextcloud speichern'),
          c.enabled && waiting ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { await run(() => post('/admin/nextcloud/retry'), 'Wird erneut versucht.'); setTimeout(async () => renderCloud(el, await get('/admin/nextcloud')), 1500); } }, 'Jetzt erneut versuchen') : null,
          c.enabled && st.done + waiting < st.photos ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { const r = await run(() => post('/admin/nextcloud/backfill')); if (r) { toast(`${r.count} Fotos eingereiht.`); setTimeout(async () => renderCloud(el, await get('/admin/nextcloud')), 1500); } } }, 'Bisherige Fotos nachholen') : null));
    }
    draw();
  }

  const views = { uebersicht, fotos, protokoll, geraete, drucker, party, einstellungen };
  async function refresh() {
    if (!alive) return;
    try { await views[page](); } catch (e) {
      if (e.status === 401) { location.hash = '#/anmelden'; return; }
      show(head(PAGES.find((p) => p[0] === page)[1]), panel('Das hat nicht geklappt', h('div', { class: 'muted' }, e.message), h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: refresh }, 'Nochmal versuchen'))));
    }
  }
  await refresh();
  // Übersicht hält sich selbst aktuell (nur solange kein Dialog offen ist)
  if (page === 'uebersicht') timer = setInterval(() => { if (!document.querySelector('.modal-bg') && document.visibilityState === 'visible') refresh(); }, 8000);

  return () => { alive = false; clearInterval(timer); if (undoPreview) undoPreview(); };
}
