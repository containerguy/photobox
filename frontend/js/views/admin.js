// Admin area. Role "admin" sees everything, role "helfer" (helper) only the overview and photos.
import { h, mount, icon, logo, toast, modal, confirmBox, fmtTime, fmtDateTime, photoNo, ago, legalLinks } from '../ui.js';
import { t, serverText, locale, currentLanguage, LANGUAGES } from '../i18n.js';
import { get, post, patch, put, del, apiUrl } from '../api.js';
import { THEMES, ACCENTS, applyUi } from '../theme.js';
import { createEditor, designName, groupName } from '../layout.js';

// Page ids are part of the URL (#/admin/<id>) and stay German; the labels come from the language files
const PAGES = [
  ['uebersicht', false],
  ['fotos', false],
  ['protokoll', true],
  ['geraete', true],
  ['drucker', true],
  ['party', true],
  ['einstellungen', true],
];
const pageTitle = (id) => t(`admin.page.${id}`);
// Log actions and print job states: id -> badge color. The ids are stored in the database; labels via admin.action.<id> / admin.job.<id>
const ACTIONS = { hochgeladen: '', druck: 'accent', mail: 'info', download: 'ok', qr: 'ok', abgewiesen: 'danger',
  anmeldung: 'warn', beigetreten: '', gekoppelt: '', geloescht: 'danger', party: 'warn', geraet: '', drucker: '', einstellungen: '', abzug: 'info', speicher: 'warn', nextcloud: 'info', mail_gesendet: 'info', mail_fehler: 'danger', druck_fertig: 'ok', druck_fehler: 'danger' };
const JOB = { freigabe: 'warn', wartet: '', druckt: 'accent', fertig: 'ok', fehler: 'danger', abgebrochen: '' };
const MAPS = new Map([[ACTIONS, 'action'], [JOB, 'job']]);
const label = (map, key) => { const k = `admin.${MAPS.get(map)}.${key}`; const v = t(k); return v === k ? key : v; };

const badge = (map, key) => h('span', { class: 'badge ' + (map[key] || '') }, label(map, key));
// Details in the log were written by the server; older entries may still be German
const detailText = (d) => serverText(d || '');
const pct = (v) => Number(v).toLocaleString(locale());
const field = (label, input) => h('label', { class: 'field' }, label, input);
const panel = (title, ...c) => h('section', { class: 'panel' }, title ? h('h2', null, title) : null, ...c);
const head = (title, sub, ...actions) => h('div', { class: 'head' }, h('div', null, h('h1', null, title), sub ? h('div', { class: 'sub' }, sub) : null), h('div', { class: 'row no-print' }, ...actions));
const img = (url, cls, alt = '') => h('img', { src: apiUrl(url), class: cls, alt, loading: 'lazy' });

// Printer warnings: errors straight from the device and the own counter for paper and ink ribbon
function printerAlerts(st, sup) {
  const out = [];
  const box = (kind, title, text) => h('div', { class: 'panel note-' + kind, role: 'alert' }, h('b', null, title), text ? h('span', { class: 'small' }, text) : null);
  if (st && st.configured) for (const p of st.problems) out.push(box('danger', t('admin.alert.printerHelp'), serverText(p.text)));
  if (sup && sup.set && sup.setLeft === 0) out.push(box('danger', t('admin.alert.setEmpty'), t('admin.alert.setEmptyText')));
  else if (sup && sup.cassette && sup.cassetteLeft === 0) out.push(box('danger', t('admin.alert.cassetteEmpty'), t('admin.alert.cassetteEmptyText')));
  else if (sup && (sup.setWarn || sup.cassetteWarn)) out.push(box('warn', t('admin.alert.suppliesLow'),
    t(sup.cassette && (!sup.set || sup.cassetteLeft <= sup.setLeft) ? 'admin.alert.cassetteLow' : 'admin.alert.setLow', { n: Math.min(sup.set ? sup.setLeft : Infinity, sup.cassette ? sup.cassetteLeft : Infinity) })));
  return out;
}

// Notice when the storage of the data folder runs low
function diskAlert(d) {
  if (!d || !d.known || !d.level) return null;
  return h('div', { class: 'panel note-' + (d.level === 2 ? 'danger' : 'warn'), role: 'alert' },
    h('b', null, d.level === 2 ? t('admin.disk.almostFull') : t('admin.disk.low')),
    h('span', { class: 'small' }, t('admin.disk.lowText', { free: d.freeText, total: d.totalText, pct: pct(d.freePct) })));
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
  let undoPreview = null; // undo an unsaved preview of the look when leaving
  const main = h('main', { class: 'main' }, h('div', { class: 'spinner' }));

  async function logout() {
    try {
      const r = await post('/auth/logout');
      location.href = me.user === 'notfall' ? '/' : r.logoutUrl || '/';
    } catch { location.hash = '#/'; }
  }

  mount(root, h('div', { class: 'admin' },
    h('nav', { class: 'side', 'aria-label': 'Admin' },
      h('a', { class: 'brand', href: '#/' }, logo(), h('span', null, t('app.name'), h('small', null, isAdmin ? t('admin.roleAdmin') : t('admin.roleHelper')))),
      pages.map(([id]) => h('a', { class: 'nav' + (id === page ? ' active' : ''), href: `#/admin/${id}`, 'aria-current': id === page ? 'page' : null }, pageTitle(id))),
      h('div', { class: 'foot' }, h('span', null, me.user === 'notfall' ? t('admin.emergencyAdmin') : me.name), h('button', { onclick: logout }, t('admin.signOut')), legalLinks('no-print'))),
    main));

  // Report errors the same way everywhere
  const run = async (fn, okText) => {
    try { const r = await fn(); if (okText) toast(okText); return r; } catch (e) { toast(e.message, true); return undefined; }
  };
  const show = (...c) => { if (alive) mount(main, ...c); };

  // ============ Overview ============
  async function uebersicht() {
    const s = await get('/admin/stats');
    const c = s.counts;
    const p = s.party;
    const kpi = (l, v, sub) => h('div', { class: 'kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, String(v)), h('div', { class: 's' }, sub));
    const pr = s.printer;
    const hasProblem = s.printerStatus.configured && s.printerStatus.problems.length;
    const prState = hasProblem ? [t('admin.printer.fault'), 'danger'] : !pr.name ? [t('admin.printer.none'), 'danger'] : pr.paused ? [t('admin.printer.paused'), 'warn'] : !pr.enabled ? [t('admin.printer.stopped'), 'danger'] : pr.state === 'printing' ? [t('admin.printer.printing'), 'accent'] : [t('admin.printer.ready'), 'ok'];
    show(
      head(pageTitle('uebersicht'), p ? `${p.name} · ${p.dateLabel}` : t('admin.noParty'),
        p && isAdmin ? h('button', { class: 'btn ' + (p.guestOpen ? 'btn-danger' : 'btn-primary'), onclick: async () => {
          if (p.guestOpen && !(await confirmBox(t('admin.guest.lockConfirm'), t('admin.guest.lock'), true))) return;
          await run(() => patch(`/admin/parties/${p.id}`, { guestOpen: !p.guestOpen }), p.guestOpen ? t('admin.guest.locked') : t('admin.guest.opened'));
          refresh();
        } }, p.guestOpen ? t('admin.guest.lockAccess') : t('admin.guest.openAccess')) : null,
        isAdmin ? h('a', { class: 'btn btn-ghost', href: '#/admin/party' }, t('admin.qrPoster')) : null),
      p && !p.open ? h('div', { class: 'panel note-warn' }, h('b', null, t('guest.closed')), h('span', { class: 'small muted' }, t('admin.guest.closedText'))) : null,
      diskAlert(s.disk),
      s.nextcloud && s.nextcloud.enabled && (s.nextcloud.failed || s.nextcloud.lastError) ? h('div', { class: 'panel note-warn', role: 'alert' }, h('b', null, t('admin.cloud.stuck', { storage: s.nextcloud.provider === 's3' ? 'S3' : 'Nextcloud' })), h('span', { class: 'small' }, `${s.nextcloud.lastError ? serverText(s.nextcloud.lastError) : t('admin.cloud.someFailed')} ${t('admin.cloud.stuckText', { n: s.nextcloud.waiting + s.nextcloud.failed })}`)) : null,
      printerAlerts(s.printerStatus, s.supplies),
      h('div', { class: 'kpis' },
        kpi(t('admin.kpi.photos'), c.photos, t('admin.kpi.photosSub', { box: c.photosBox, guests: c.photosGast })),
        kpi(t('admin.kpi.prints'), c.prints, t('admin.kpi.printsSub', { n: s.queue.length })),
        kpi(t('admin.kpi.mails'), c.mailsSent, t('admin.kpi.mailsSub', { n: c.mailsQueued }) + (c.mailsFailed ? ` · ${t('admin.kpi.mailsFailed', { n: c.mailsFailed })}` : '')),
        kpi(t('admin.kpi.devices'), c.devicesBox + c.devicesGast, t('admin.kpi.devicesSub', { box: c.devicesBox, guests: c.devicesGast, rejected: c.rejected }))),
      h('div', { class: 'cols' },
        panel(null,
          h('div', { class: 'panel-head' }, h('h2', null, pageTitle('drucker')), h('span', { class: 'badge ' + prState[1] }, prState[0])),
          h('div', { class: 'small muted' }, pr.name ? [t('admin.printer.active', { name: pr.name }), s.supplies.cassette ? t('admin.printer.cassetteLeft', { n: s.supplies.cassetteLeft }) : null, s.supplies.set ? t('admin.printer.setLeft', { n: s.supplies.setLeft }) : null].filter(Boolean).join(' · ') : t('admin.printer.setUp')),
          isAdmin ? h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post('/admin/printing/pause', { paused: !pr.paused }), pr.paused ? t('admin.printer.resumed') : t('admin.printer.pausedToast')); refresh(); } }, pr.paused ? t('admin.printer.resume') : t('admin.printer.pause')),
            h('a', { class: 'btn btn-ghost btn-sm', href: '#/admin/drucker' }, t('admin.printer.manage'))) : null,
          h('h2', { style: { marginTop: '6px' } }, t('admin.queue')),
          s.queue.length ? s.queue.map((j) => jobRow(j, refresh)) : h('div', { class: 'small muted' }, t('admin.queueEmpty'))),
        panel(t('admin.latestActivity'),
          s.activity.length ? s.activity.map((e) => h('div', { class: 'list-row' },
            h('span', { class: 'small muted', style: { flex: '0 0 44px' } }, fmtTime(e.at)), badge(ACTIONS, e.action),
            h('span', { style: { minWidth: 0 } }, h('b', null, e.actor || ''), e.detail ? ` · ${detailText(e.detail)}` : ''))) : h('div', { class: 'small muted' }, t('admin.nothingYet')),
          isAdmin ? h('a', { href: '#/admin/protokoll', class: 'small', style: { fontWeight: 600 } }, t('admin.fullLog')) : null)),
      panel(null,
        h('div', { class: 'panel-head' }, h('h2', null, t('admin.latestPhotos')), h('a', { href: '#/admin/fotos', class: 'small', style: { fontWeight: 600 } }, t('admin.allPhotos'))),
        s.latest.length ? h('div', { class: 'thumbs' }, s.latest.map((x) => h('a', { class: 'thumb', href: '#/admin/fotos' }, img(x.thumbUrl, '', t('admin.photoN', { no: photoNo(x.no) })), h('div', { class: 'meta' }, h('b', null, photoNo(x.no))))))
          : h('div', { class: 'small muted' }, t('admin.noPhotos'))));
  }

  function jobRow(j, reload) {
    return h('div', { class: 'list-row' },
      j.thumbUrl ? img(j.thumbUrl, 'mini') : h('div', { class: 'mini' }),
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', null, j.photoNo ? photoNo(j.photoNo) : t('admin.testPrint'), ` · ${j.copies}×`), h('div', { class: 'small muted' }, `${j.requestedBy || ''} · ${fmtTime(j.createdAt)}`)),
      badge(JOB, j.status),
      isAdmin && j.status === 'freigabe' ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { await run(() => post(`/admin/print-jobs/${j.id}/approve`), t('admin.job.approved')); reload(); } }, t('admin.job.approve')) : null,
      isAdmin && ['freigabe', 'wartet', 'druckt'].includes(j.status) ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post(`/admin/print-jobs/${j.id}/cancel`), t('admin.job.cancelled')); reload(); } }, t('common.cancel')) : null);
  }

  // ============ Photos ============
  async function fotos() {
    let filter = '';
    let selected = null;
    let items = [];
    const grid = h('div', { class: 'thumbs' });
    const chips = h('div', { class: 'row', role: 'group', 'aria-label': t('admin.photos.filter') });
    const detail = h('aside', { class: 'panel detail' }, h('div', { class: 'small muted' }, t('admin.photos.clickHint')));
    const more = h('button', { class: 'btn btn-ghost', hidden: true, onclick: () => load(true) }, t('admin.loadMore'));

    async function load(append) {
      const r = await run(() => get(`/admin/photos?filter=${filter}&limit=60&offset=${append ? items.length : 0}`));
      if (!r) return;
      items = append ? items.concat(r.items) : r.items;
      more.hidden = r.items.length < 60;
      const cs = r.counts;
      chips.replaceChildren(...[['', t('admin.photos.all', { n: cs.alle })], ['box', t('admin.photos.box', { n: cs.box })], ['gast', t('admin.photos.guests', { n: cs.gast })], ['gedruckt', t('admin.photos.printed', { n: cs.gedruckt })], ['mail', t('admin.photos.mailed', { n: cs.mail })]]
        .map(([f, l]) => h('button', { class: 'chip' + (filter === f ? ' active' : ''), 'aria-pressed': String(filter === f), onclick: () => { filter = f; load(); } }, l)));
      renderGrid();
    }
    function renderGrid() {
      grid.replaceChildren(...items.map((p) => h('button', { class: 'thumb' + (selected === p.id ? ' sel' : ''), onclick: () => select(p.id) },
        img(p.thumbUrl, '', t('admin.photoN', { no: photoNo(p.no) })),
        h('div', { class: 'meta' }, h('b', null, photoNo(p.no)), h('span', { class: 'muted' }, `${fmtTime(p.createdAt)}${p.printed ? ` · ${p.printed}× ` : ''}${p.mailed ? ` · ${t('admin.action.mail')}` : ''}`)))));
      if (!items.length) grid.replaceChildren(h('div', { class: 'small muted' }, t('admin.photos.none')));
    }
    async function select(id) {
      selected = id;
      renderGrid();
      const p = await run(() => get(`/admin/photos/${id}`));
      if (!p) return;
      let copies = 1;
      const seg = h('div', { class: 'seg', role: 'group', 'aria-label': t('guest.copies') });
      const renderSeg = () => seg.replaceChildren(...[1, 2, 3].map((n) => h('button', { class: copies === n ? 'on' : '', 'aria-pressed': String(copies === n), onclick: () => { copies = n; renderSeg(); } }, `${n}×`)));
      renderSeg();
      mount(detail,
        h('div', { class: 'panel-head' }, h('h2', null, t('admin.photoN', { no: photoNo(p.no) })), h('span', { class: 'badge' }, p.source === 'box' ? t('admin.source.box') : p.source === 'gast' ? t('admin.source.guest') : t('admin.source.admin'))),
        h('div', { style: { borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border)' } }, img(p.printUrl, '', t('admin.printN', { no: photoNo(p.no) }))),
        h('dl', { class: 'dl' },
          h('div', null, h('dt', null, t('admin.photos.taken')), h('dd', null, fmtDateTime(p.createdAt))),
          h('div', null, h('dt', null, t('admin.photos.device')), h('dd', null, p.deviceName || t('admin.source.admin'))),
          h('div', null, h('dt', null, t('admin.photos.ip')), h('dd', null, p.ip || t('admin.unknown'))),
          h('div', null, h('dt', null, t('admin.photos.size')), h('dd', null, `${p.width} × ${p.height}`))),
        h('div', { class: 'row' }, seg,
          h('button', { class: 'btn btn-primary grow', onclick: async () => { await run(() => post(`/admin/photos/${id}/reprint`, { copies }), t('admin.photos.reprintQueued', { n: copies })); select(id); } }, icon('print', 18), t('admin.photos.reprint'))),
        h('div', { class: 'row' },
          h('a', { class: 'btn btn-ghost grow', href: apiUrl(p.printDownloadUrl), download: '' }, icon('download', 18), t('admin.photos.download')),
          isAdmin ? h('button', { class: 'btn btn-ghost grow', onclick: () => mailTo(id) }, icon('mail', 18), t('guest.byMail')) : null),
        isAdmin ? h('div', { class: 'row' },
          h('button', { class: 'btn btn-ghost grow', onclick: () => editBanner(p) }, icon('image', 18), t('admin.photos.changeBanner')),
          p.layout.design === 'ohne' ? null : h('button', { class: 'btn btn-ghost grow', onclick: async () => {
            if (!(await confirmBox(t('admin.photos.removeBannerConfirm', { no: photoNo(p.no) }), t('admin.photos.removeBanner')))) return;
            const ok = await run(() => patch(`/admin/photos/${id}/layout`, { design: 'ohne' }), t('admin.photos.bannerRemoved'));
            if (ok) { await load(); select(id); }
          } }, t('admin.photos.removeBanner'))) : null,
        h('div', { class: 'small muted' }, t('admin.photos.downloadLabel'),
          h('a', { href: apiUrl(p.downloadUrl), download: '' }, t('admin.photos.original')), ' · ',
          h('a', { href: apiUrl(p.printDownloadUrl), download: '' }, t('admin.photos.asPrinted'))),
        isAdmin ? h('button', { class: 'btn btn-danger', onclick: async () => {
          if (!(await confirmBox(t('admin.photos.deleteConfirm', { no: photoNo(p.no) }), t('admin.delete'), true))) return;
          await run(() => del(`/admin/photos/${id}`), t('admin.photos.deleted'));
          selected = null;
          mount(detail, h('div', { class: 'small muted' }, t('admin.photos.deleted')));
          load();
        } }, t('admin.photos.delete')) : null,
        h('h2', { style: { marginTop: '4px' } }, t('admin.photos.history')),
        p.events.map((e) => h('div', { class: 'list-row', style: { padding: '6px 0', fontSize: '13px' } },
          h('span', { class: 'muted', style: { flex: '0 0 44px' } }, fmtTime(e.at)), badge(ACTIONS, e.action), h('span', { style: { minWidth: 0 } }, `${e.actor || ''}${e.detail ? ' · ' + detailText(e.detail) : ''}`))));
    }
    // Change the banner afterwards: the same editor as at the box, here with all designs
    function editBanner(p) {
      const close = () => { editor.stop(); bg.remove(); };
      const editor = createEditor({ layout: p.editor }, p, {
        onSave: async (l) => {
          const ok = await run(() => patch(`/admin/photos/${p.id}/layout`, l), t('admin.photos.reprinted'));
          if (!ok) return;
          close();
          await load();
          select(p.id);
        },
        onCancel: close,
      });
      const bg = h('div', { class: 'edit-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('admin.photos.changeBannerOf', { no: photoNo(p.no) }) }, editor.el);
      document.body.appendChild(bg);
    }
    async function mailTo(id) {
      const inp = h('input', { class: 'input', type: 'email', placeholder: t('guest.mailPlaceholder'), 'aria-label': t('box.mailAddress') });
      const ok = await modal(t('admin.photos.mailTitle'), inp, [{ label: t('common.cancel'), value: false }, { label: t('guest.send'), value: true, class: 'btn-primary' }]);
      if (ok && inp.value.trim()) { await run(() => post(`/admin/photos/${id}/mail`, { to: inp.value.trim(), lang: currentLanguage() }), t('admin.photos.mailQueued')); select(id); }
    }

    show(
      head(pageTitle('fotos'), t('admin.photos.sub'),
        isAdmin ? h('a', { class: 'btn btn-ghost', href: apiUrl('/api/v1/admin/photos-export.zip') }, icon('download', 18), t('admin.photos.zip')) : null),
      h('div', { class: 'split' }, h('div', { class: 'grow' }, chips, grid, more), detail));
    await load();
  }

  // ============ Log ============
  async function protokoll() {
    let rows = [];
    const q = h('input', { class: 'input', type: 'search', placeholder: t('admin.log.searchPlaceholder'), 'aria-label': t('admin.log.search'), style: { maxWidth: '320px' } });
    const act = h('select', { class: 'input', 'aria-label': t('admin.log.action'), style: { maxWidth: '220px' } }, h('option', { value: '' }, t('admin.log.allActions')), Object.keys(ACTIONS).map((k) => h('option', { value: k }, label(ACTIONS, k))));
    const body = h('tbody');
    const more = h('button', { class: 'btn btn-ghost', hidden: true, onclick: () => load(true) }, t('admin.loadMore'));
    const csv = h('a', { class: 'btn btn-ghost', href: '#' }, icon('download', 18), t('admin.log.csv'));
    const qs = () => `q=${encodeURIComponent(q.value.trim())}&action=${encodeURIComponent(act.value)}`;
    async function load(append) {
      const r = await run(() => get(`/admin/log?${qs()}&limit=100&offset=${append ? rows.length : 0}`));
      if (!r) return;
      rows = append ? rows.concat(r) : r;
      more.hidden = r.length < 100;
      csv.href = apiUrl(`/api/v1/admin/log.csv?${qs()}`);
      body.replaceChildren(...rows.map((e) => h('tr', null,
        h('td', { class: 'num' }, fmtDateTime(e.at)), h('td', null, e.actor || ''), h('td', null, badge(ACTIONS, e.action)),
        h('td', { class: 'num' }, e.photoNo ? photoNo(e.photoNo) : ''), h('td', null, detailText(e.detail)), h('td', { class: 'num' }, e.ip || ''))));
      if (!rows.length) body.replaceChildren(h('tr', null, h('td', { colspan: 6, class: 'muted' }, t('admin.log.empty'))));
    }
    let debounce;
    q.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => load(), 300); });
    act.addEventListener('change', () => load());
    show(
      head(pageTitle('protokoll'), t('admin.log.sub'), csv),
      h('div', { class: 'row' }, q, act),
      h('div', { class: 'table-wrap' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, [t('admin.log.time'), t('admin.photos.device'), t('admin.log.action'), t('admin.log.photo'), t('admin.log.details'), 'IP'].map((x) => h('th', { scope: 'col' }, x)))), body)),
      more);
    await load();
  }

  // ============ Devices ============
  async function geraete() {
    const list = await get('/admin/devices');
    const codeBox = h('div', { 'aria-live': 'polite' });
    async function newCode() {
      const r = await run(() => post('/admin/pairing-codes'));
      if (r) mount(codeBox, h('div', { class: 'code-big' }, r.code.slice(0, 3) + ' ' + r.code.slice(3)), h('div', { class: 'small muted' }, t('admin.devices.codeValid', { time: fmtTime(r.expiresAt) })));
    }
    async function rename(d) {
      const inp = h('input', { class: 'input', value: d.name, 'aria-label': t('admin.name') });
      const ok = await modal(t('admin.devices.rename'), inp, [{ label: t('common.cancel'), value: false }, { label: t('guest.save'), value: true, class: 'btn-primary' }]);
      if (ok) { await run(() => patch(`/admin/devices/${d.id}`, { name: inp.value })); refresh(); }
    }
    async function dropNick(d) {
      if (!(await confirmBox(t('admin.devices.dropNickConfirm', { nick: d.nick, name: d.name }), t('admin.remove'), true))) return;
      await run(() => patch(`/admin/devices/${d.id}`, { nick: '' }), t('guest.nameRemoved'));
      refresh();
    }
    show(
      head(pageTitle('geraete'), t('admin.devices.sub')),
      panel(t('admin.devices.pairTitle'),
        h('p', { class: 'small muted' }, t('admin.devices.pairText')),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', onclick: newCode }, t('admin.devices.newCode'))), codeBox),
      h('div', { class: 'table-wrap' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, [t('admin.photos.device'), t('admin.devices.kind'), t('admin.devices.lastSeen'), t('admin.kpi.photos'), t('admin.devices.prints'), t('admin.devices.mails'), t('admin.devices.status'), ''].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, list.length ? list.map((d) => h('tr', null,
          h('td', null, h('b', null, d.nick || d.name), d.nick ? h('div', { class: 'small muted' }, t('admin.devices.nickBy', { name: d.name })) : null, h('div', { class: 'small muted', style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${d.lastIp || ''} · ${d.userAgent || ''}`)),
          h('td', null, h('span', { class: 'badge ' + (d.kind === 'box' ? 'accent' : '') }, d.kind === 'box' ? t('admin.source.box') : t('admin.source.guest'))),
          h('td', { class: 'num' }, ago(d.lastSeen)), h('td', { class: 'num' }, d.photos), h('td', { class: 'num' }, d.printsUsed), h('td', { class: 'num' }, d.mailsUsed),
          h('td', null, d.blocked ? h('span', { class: 'badge danger' }, t('admin.devices.blocked')) : h('span', { class: 'badge ok' }, t('admin.devices.active'))),
          h('td', null, h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
            h('button', { class: 'btn btn-ghost btn-sm', onclick: () => rename(d) }, t('admin.name')),
            d.nick ? h('button', { class: 'btn btn-ghost btn-sm', title: t('admin.devices.dropNickTitle'), onclick: () => dropNick(d) }, t('admin.devices.dropNick')) : null,
            d.kind === 'gast' ? h('button', { class: 'btn btn-ghost btn-sm', title: t('admin.devices.resetTitle'), onclick: async () => { await run(() => patch(`/admin/devices/${d.id}`, { resetLimits: true }), t('admin.devices.resetDone')); refresh(); } }, t('admin.devices.reset')) : null,
            h('button', { class: 'btn btn-sm ' + (d.blocked ? 'btn-ghost' : 'btn-danger'), onclick: async () => { await run(() => patch(`/admin/devices/${d.id}`, { blocked: !d.blocked })); refresh(); } }, d.blocked ? t('admin.devices.unblock') : t('admin.guest.lock'))))))
          : h('tr', null, h('td', { colspan: 8, class: 'muted' }, t('admin.devices.none')))))));
  }

  // ============ Printers ============
  async function drucker() {
    const [pr, jobs] = await Promise.all([get('/admin/printers'), get('/admin/print-jobs?all=1')]);
    const active = pr.activePrinter || (pr.printers.find((x) => x.isDefault) || {}).name;
    const found = h('div', { 'aria-live': 'polite' });

    async function search() {
      mount(found, h('div', { class: 'row small muted' }, h('div', { class: 'spinner', style: { width: '24px', height: '24px' } }), t('admin.pr.searching')));
      const r = await run(() => get('/admin/printers/discover'));
      if (!r) return mount(found);
      if (!r.devices.length) return mount(found, h('div', { class: 'small muted' }, t('admin.pr.noneFound')));
      const dev = h('select', { class: 'input' }, r.devices.map((d) => h('option', { value: d.uri }, d.info || d.uri)));
      const drv = h('select', { class: 'input' }, r.drivers.map((d) => h('option', { value: d.model }, d.name)));
      const name = h('input', { class: 'input', value: 'selphy', pattern: '[A-Za-z0-9_-]+' });
      mount(found, h('div', { class: 'form-grid' }, field(t('admin.pr.foundDevice'), dev), field(t('admin.pr.driver'), drv), field(t('admin.name'), name)),
        r.drivers.length ? null : h('div', { class: 'small', style: { color: 'var(--danger)' } }, t('admin.pr.noDriver')),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', disabled: !r.drivers.length, onclick: async () => {
          const ok = await run(() => post('/admin/printers', { name: name.value.trim(), uri: dev.value, model: drv.value }), t('admin.pr.added'));
          if (ok) refresh();
        } }, t('admin.pr.add'))));
    }

    const st = pr.status;
    // Known paper sizes (IPP media names); labels via admin.media.<name>
    const MEDIA = ['jpn_hagaki_100x148mm', 'na_index-4x6_4x6in', 'iso_a4_210x297mm', 'iso_a5_148x210mm', 'iso_a6_105x148mm', 'na_letter_8.5x11in', 'na_5x7_5x7in', 'oe_photo-l_3.5x5in'];
    const mediaLabel = (m) => (MEDIA.includes(m) ? `${t(`admin.media.${m}`)} (${m})` : m);
    const meter = (id, title, left, cap, warn, what, btn) => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      h('div', { class: 'panel-head' }, h('b', null, title), h('span', { class: 'badge ' + (left === 0 ? 'danger' : warn ? 'warn' : 'ok') }, t('admin.pr.leftOf', { n: left, cap }))),
      h('div', { role: 'img', 'aria-label': `${title}: ${t('admin.pr.leftOf', { n: left, cap })}`, style: { height: '10px', borderRadius: '5px', background: 'var(--surface-2)', overflow: 'hidden' } },
        h('div', { style: { height: '100%', width: `${cap ? Math.round((left / cap) * 100) : 0}%`, background: left === 0 ? '#B42318' : warn ? '#D97706' : '#15803D' } })),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
        if (!(await confirmBox(t('admin.pr.resetConfirm', { what: btn, cap }), t('admin.pr.resetCounter')))) return;
        await run(() => post('/admin/supplies/reset', { what, id }), t('admin.pr.counterReset')); refresh();
      } }, btn)));

    // Correct the counters by hand, e.g. after prints sent straight from a phone past the box
    const correct = async (id, sup) => {
      const n = h('input', { class: 'input', type: 'number', step: 1, min: -500, max: 500, value: 1, inputmode: 'numeric' });
      const party = h('input', { type: 'checkbox', checked: true });
      const after = h('div', { class: 'small muted' });
      const update = () => {
        const d = parseInt(n.value, 10) || 0;
        const left = (l, cap) => t('admin.pr.leftOf', { n: Math.min(cap, Math.max(0, l - d)), cap });
        mount(after, [sup.cassette ? `${t('admin.pr.cassette')}: ${left(sup.cassetteLeft, sup.cassetteCapacity)}` : null,
          sup.set ? `${t('admin.pr.set')}: ${left(sup.setLeft, sup.setCapacity)}` : null].filter(Boolean).join(' · '));
      };
      n.oninput = update; update();
      const ok = await modal(t('admin.pr.correctTitle'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
          field(t('admin.pr.correctLabel'), n), after,
          h('label', { class: 'check' }, party, h('span', null, t('admin.pr.correctParty')))),
        [{ label: t('common.cancel'), value: false }, { label: t('admin.pr.correct'), value: true, class: 'btn-primary' }]);
      const delta = parseInt(n.value, 10);
      if (!ok || !Number.isInteger(delta) || delta === 0) return;
      if (await run(() => post('/admin/supplies/adjust', { id, delta, party: party.checked }), t('admin.pr.corrected'))) refresh();
    };
    const correctBtn = (id, sup) => (sup.set || sup.cassette ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => correct(id, sup) }, t('admin.pr.correct')) : null);

    // One card per printer: address, paper size and counters belong to that printer
    function printerCard(p) {
      const isActive = p.id === pr.activePrinterId;
      const sup = p.supplies;
      const state = !isActive ? [t('admin.pr.standby'), ''] : !st.reachable ? [t('admin.pr.unreachable'), 'danger'] : st.problems.length ? [t('admin.printer.fault'), 'danger'] : st.state === 'printing' ? [t('admin.printer.printing'), 'accent'] : [t('admin.printer.ready'), 'ok'];
      const name = h('input', { class: 'input', value: p.name, maxlength: 40 });
      const host = h('input', { class: 'input', value: p.uri, autocomplete: 'off', spellcheck: 'false' });
      const list = isActive ? (st.queue.mediaList || []) : [];
      const media = list.length
        ? h('select', { class: 'input' }, h('option', { value: '' }, t('admin.pr.mediaAuto')),
            [...new Set([p.media, ...list].filter(Boolean))].map((m) => h('option', { value: m, selected: m === p.media }, mediaLabel(m))))
        : h('input', { class: 'input', value: p.media, placeholder: t('admin.pr.emptyAuto'), autocomplete: 'off', spellcheck: 'false' });
      const scaling = h('select', { class: 'input' }, [['', t('admin.pr.auto')], ['fit', t('admin.pr.fit')], ['fill', t('admin.pr.fill')]].map(([v, text]) => h('option', { value: v, selected: v === p.scaling }, text)));
      const setCap = h('input', { class: 'input', type: 'number', min: 0, value: p.setCapacity });
      const casCap = h('input', { class: 'input', type: 'number', min: 0, value: p.cassetteCapacity });
      const save = async () => {
        const body = { name: name.value, media: media.value.trim(), scaling: scaling.value, setCapacity: setCap.value, cassetteCapacity: casCap.value };
        if (host.value.trim() !== p.uri) body.host = host.value.trim();
        if (await run(() => put(`/admin/printers/ipp/${p.id}`, body), t('admin.pr.saved'))) refresh();
      };
      return h('section', { class: 'panel printer-card' + (isActive ? ' active' : '') },
        h('div', { class: 'panel-head' }, h('h2', null, p.name),
          h('div', { class: 'row' }, isActive ? h('span', { class: 'badge accent' }, t('admin.pr.boxPrinter')) : null, h('span', { class: 'badge ' + state[1] }, state[0]))),
        isActive ? h('dl', { class: 'dl' },
          h('div', null, h('dt', null, t('admin.pr.model')), h('dd', null, st.model || t('admin.unknown'))),
          h('div', null, h('dt', null, t('admin.pr.printsOn')), h('dd', null, st.queue.pageSize ? mediaLabel(st.queue.pageSize) : t('admin.pr.printerDefault'))),
          h('div', null, h('dt', null, t('admin.pr.checked')), h('dd', null, st.checkedAt ? fmtTime(st.checkedAt) : t('admin.pr.notYet'))),
          h('div', null, h('dt', null, t('admin.pr.message')), h('dd', null, st.problems.length ? st.problems.map((x) => serverText(x.text)).join(' ') : st.message || t('admin.pr.noMessage')))) : null,
        isActive && st.queue.error ? h('div', { class: 'small', style: { color: 'var(--danger)' } }, t('admin.pr.notReady', { error: serverText(st.queue.error) })) : null,
        isActive && st.queue.mediaUnknown ? h('div', { class: 'small', style: { color: 'var(--danger)' } }, t('admin.pr.mediaUnknown', { media: p.media })) : null,
        h('div', { class: 'form-grid' }, field(t('admin.name'), name), field(t('admin.pr.address'), host), field(t('admin.pr.media'), media), field(t('admin.pr.scaling'), scaling),
          field(t('admin.pr.perSet'), setCap), field(t('admin.pr.perCassette'), casCap)),
        p.uri.startsWith('ipps://') ? h('p', { class: 'small muted', style: { wordBreak: 'break-all' } },
          p.tlsFingerprint ? t('admin.pr.tlsPinned', { fp: p.tlsFingerprint }) : t('admin.pr.tlsPending')) : null,
        !isActive && !p.media ? h('p', { class: 'small muted' }, t('admin.pr.mediaListLater')) : null,
        sup.cassette ? meter(p.id, t('admin.pr.cassette'), sup.cassetteLeft, sup.cassetteCapacity, sup.cassetteWarn, 'kassette', t('admin.pr.cassetteChanged')) : null,
        sup.set ? meter(p.id, t('admin.pr.set'), sup.setLeft, sup.setCapacity, sup.setWarn, 'set', t('admin.pr.newSet')) : null,
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-ghost btn-sm', onclick: save }, t('guest.save')),
          correctBtn(p.id, sup),
          p.tlsFingerprint ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
            if (!(await confirmBox(t('admin.pr.repinConfirm'), t('layout.apply')))) return;
            if (await run(() => put(`/admin/printers/ipp/${p.id}`, { repin: true }), t('admin.pr.repinned'))) refresh();
          } }, t('admin.pr.repin')) : null,
          !isActive ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { if (await run(() => post(`/admin/printers/ipp/${p.id}/activate`), t('admin.pr.nowActive', { name: p.name }))) refresh(); } }, t('admin.pr.makeActive')) : null,
          !isActive ? h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
            if (!(await confirmBox(t('admin.pr.removeConfirm', { name: p.name }), t('admin.remove'), true))) return;
            if (await run(() => del(`/admin/printers/ipp/${p.id}`), t('admin.pr.removed'))) refresh();
          } }, t('admin.remove')) : null));
    }

    const newName = h('input', { class: 'input', placeholder: t('admin.pr.namePlaceholder'), maxlength: 40, id: 'prname' });
    const newHost = h('input', { class: 'input', placeholder: t('admin.pr.hostPlaceholder'), autocomplete: 'off', id: 'prhost' });
    const addBtn = h('button', { class: 'btn btn-primary', onclick: async () => {
      addBtn.disabled = true;
      const body = { host: newHost.value.trim() };
      if (newName.value.trim()) body.name = newName.value.trim();
      const r = await run(() => post('/admin/printers/ipp', body), t('admin.pr.created'));
      addBtn.disabled = false;
      if (r) refresh();
    } }, t('admin.pr.add'));
    const ipp = pr.ippPrinters || [];

    show(
      head(pageTitle('drucker'), t('admin.pr.sub'),
        h('button', { class: 'btn btn-ghost', onclick: async () => { await run(() => post('/admin/printing/pause', { paused: !pr.paused }), pr.paused ? t('admin.printer.resumed') : t('admin.printer.pausedToast')); refresh(); } }, pr.paused ? t('admin.printer.resume') : t('admin.printer.pause')),
        h('button', { class: 'btn btn-primary', onclick: async () => { await run(() => post('/admin/printers/test'), t('admin.pr.testQueued')); refresh(); } }, icon('print', 18), t('admin.testPrint'))),
      pr.paused ? h('div', { class: 'panel note-warn' }, h('b', null, t('admin.pr.pausedTitle')), h('span', { class: 'small muted' }, t('admin.pr.pausedText'))) : null,
      printerAlerts(st, null),
      h('div', { class: 'cols' },
        ipp.map(printerCard),
        ipp.length >= (pr.maxPrinters || 8) ? null : panel(ipp.length ? t('admin.pr.addAnother') : t('admin.pr.add'),
          h('p', { class: 'small muted' }, t('admin.pr.addText')),
          h('div', { class: 'form-grid' }, field(t('admin.name'), newName), field(t('admin.photos.ip'), newHost)),
          h('div', { class: 'row' }, addBtn),
          h('p', { class: 'small muted' }, t('admin.pr.selphyCount')))),
      st.mode === 'cups' && !ipp.length && (pr.supplies.set || pr.supplies.cassette) ? panel(t('admin.pr.paperInk'),
        pr.supplies.cassette ? meter('', t('admin.pr.cassette'), pr.supplies.cassetteLeft, pr.supplies.cassetteCapacity, pr.supplies.cassetteWarn, 'kassette', t('admin.pr.cassetteChanged')) : null,
        pr.supplies.set ? meter('', t('admin.pr.set'), pr.supplies.setLeft, pr.supplies.setCapacity, pr.supplies.setWarn, 'set', t('admin.pr.newSet')) : null,
        h('div', { class: 'row' }, correctBtn('', pr.supplies))) : null,
      st.mode !== 'cups' ? null : h('div', { class: 'cols' },
        pr.printers.length ? pr.printers.map((p) => h('section', { class: 'panel printer-card' + (p.name === active ? ' active' : '') },
          h('div', { class: 'panel-head' }, h('h2', null, p.name),
            h('div', { class: 'row' }, p.name === active ? h('span', { class: 'badge accent' }, t('admin.pr.boxPrinter')) : null,
              h('span', { class: 'badge ' + (!p.enabled ? 'danger' : p.state === 'printing' ? 'accent' : 'ok') }, !p.enabled ? t('admin.printer.stopped') : p.state === 'printing' ? t('admin.printer.printing') : t('admin.printer.ready')))),
          h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, p.uri || t('admin.pr.addressUnknown')),
          !p.enabled ? h('div', { class: 'small' }, t('admin.pr.cupsStopped')) : null,
          h('div', { class: 'row' },
            p.name !== active ? h('button', { class: 'btn btn-primary btn-sm', onclick: async () => { await run(() => post(`/admin/printers/${encodeURIComponent(p.name)}/activate`), t('admin.pr.nowActive', { name: p.name })); refresh(); } }, t('admin.pr.makeActive')) : null,
            !p.enabled ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => post(`/admin/printers/${encodeURIComponent(p.name)}/enable`), t('admin.pr.started')); refresh(); } }, t('admin.pr.restart')) : null,
            h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
              if (!(await confirmBox(t('admin.pr.removeConfirm', { name: p.name }), t('admin.remove'), true))) return;
              await run(() => del(`/admin/printers/${encodeURIComponent(p.name)}`), t('admin.pr.removed')); refresh();
            } }, t('admin.remove')))))
          : panel(t('admin.pr.noQueue'), h('div', { class: 'small muted' }, t('admin.pr.noQueueText'))),
        panel(t('admin.pr.otherTitle'),
          h('p', { class: 'small muted' }, t('admin.pr.otherText')),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: search }, t('admin.pr.search'))), found)),
      panel(t('admin.pr.jobs'),
        jobs.length ? jobs.slice(0, 40).map((j) => jobRow(j, refresh)) : h('div', { class: 'small muted' }, t('admin.pr.noJobs'))));
  }

  // ============ Party & Aushang ============
  const toLocal = (ts) => { if (!ts) return ''; const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
  const fromLocal = (v) => (v ? new Date(v).getTime() : null);

  async function party() {
    const list = await get('/admin/parties');
    const cur = list.find((p) => p.active);
    if (!cur) return show(head(pageTitle('party')), panel(t('admin.noParty'), newPartyForm()));
    const poster = await get(`/admin/parties/${cur.id}/poster`);
    const name = h('input', { class: 'input', value: cur.name, maxlength: 60 });
    const date = h('input', { class: 'input', value: cur.dateFixed || '', maxlength: 30, placeholder: t('admin.party.autoDate', { date: cur.dateLabel }) });
    const from = h('input', { class: 'input', type: 'datetime-local', value: toLocal(cur.startsAt) });
    const to = h('input', { class: 'input', type: 'datetime-local', value: toLocal(cur.endsAt) });

    function newPartyForm() {
      const n = h('input', { class: 'input', placeholder: t('admin.party.namePlaceholder'), maxlength: 60 });
      const d = h('input', { class: 'input', maxlength: 30, placeholder: t('admin.party.datePlaceholder') });
      return [h('p', { class: 'small muted' }, t('admin.party.newText')),
        h('div', { class: 'form-grid' }, field(t('admin.name'), n), field(t('admin.party.dateField'), d)),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', onclick: async () => { const ok = await run(() => post('/admin/parties', { name: n.value, dateLabel: d.value }), t('admin.party.created')); if (ok) refresh(); } }, t('admin.party.start')))];
    }

    // Poster with or without the Wi-Fi part. The choice applies to preview and print and is remembered in the browser.
    let withWifi = Boolean(poster.wifiQr);
    try { if (localStorage.getItem('photobox-aushang-wlan') === '0') withWifi = false; } catch { /* without storage the default applies */ }
    const posterGrid = h('div', { class: 'grid' });
    const wifiBtns = [[t('admin.party.withWifi'), true], [t('admin.party.withoutWifi'), false]].map(([text, on]) => h('button', { class: 'btn', type: 'button', onclick: () => {
      withWifi = on;
      try { localStorage.setItem('photobox-aushang-wlan', on ? '1' : '0'); } catch { /* not a problem */ }
      drawPoster();
    } }, text));
    // Fixed code (always leads to the active party) or the code of this one party
    const fixed = poster.fixed && poster.fixed.enabled ? poster.fixed : null;
    let useFixed = Boolean(fixed);
    try { if (localStorage.getItem('photobox-aushang-code') === 'party') useFixed = false; } catch { /* without storage the default applies */ }
    const codeBtns = [[t('admin.party.fixedCode'), true], [t('start.partyCode'), false]].map(([text, on]) => h('button', { class: 'btn', type: 'button', onclick: () => {
      useFixed = on;
      try { localStorage.setItem('photobox-aushang-code', on ? 'fest' : 'party'); } catch { /* not a problem */ }
      drawPoster();
    } }, text));
    const posterTitle = h('div', { style: { fontSize: '20px', color: '#5B6474', marginTop: '6px' } });
    function drawPoster() {
      const wifi = withWifi && poster.wifiQr;
      const fix = useFixed && fixed;
      // The poster with the fixed code stays up, so it shows no date and no party name
      posterTitle.textContent = `${cur.name} · ${cur.dateLabel}`;
      posterTitle.hidden = Boolean(fix);
      codeBtns.forEach((b, i) => {
        const active = (i === 0) === Boolean(fix);
        b.className = 'btn ' + (active ? 'btn-primary' : 'btn-ghost');
        b.setAttribute('aria-pressed', String(active));
      });
      posterGrid.replaceChildren(...[
        wifi ? h('div', null, h('div', { class: 'step' }, t('admin.party.step1')), h('img', { src: poster.wifiQr, alt: t('admin.party.wifiQrAlt') }), h('div', { style: { marginTop: '8px' } }, poster.ssid)) : null,
        h('div', null, h('div', { class: 'step' }, wifi ? t('admin.party.step2') : t('admin.party.scanGo')), h('img', { src: fix ? fixed.qr : poster.appQr, alt: t('admin.party.appQrAlt') }),
          h('div', { style: { marginTop: '8px' } }, t('admin.party.codeLabel'), h('b', { style: { letterSpacing: '.08em' } }, fix ? fixed.code : cur.code))),
      ].filter(Boolean));
      wifiBtns.forEach((b, i) => {
        const active = (i === 0) === withWifi;
        b.className = 'btn ' + (active ? 'btn-primary' : 'btn-ghost');
        b.setAttribute('aria-pressed', String(active));
      });
    }
    drawPoster();

    show(
      head(pageTitle('party'), `${cur.name} · ${cur.dateLabel}`,
        fixed ? h('div', { class: 'row', role: 'group', 'aria-label': t('admin.party.codeChoice') }, ...codeBtns) : null,
        poster.wifiQr ? h('div', { class: 'row', role: 'group', 'aria-label': t('admin.party.wifiChoice') }, ...wifiBtns) : null,
        h('button', { class: 'btn btn-primary', onclick: () => window.print() }, icon('print', 18), t('admin.party.printPoster'))),
      h('section', { class: 'panel poster' },
        h('h1', null, t('app.name')),
        posterTitle,
        posterGrid,
        h('p', { style: { marginTop: '24px', fontSize: '18px' } }, t('admin.party.posterText'))),
      h('div', { class: 'cols no-print' },
        panel(t('admin.party.edit'),
          h('div', { class: 'form-grid' }, field(t('admin.name'), name), field(t('admin.party.dateField'), date), field(t('admin.party.from'), from), field(t('admin.party.to'), to)),
          h('p', { class: 'small muted' }, cur.dateAuto ? t('admin.party.dateAutoText', { date: cur.dateLabel }) : t('admin.party.dateFixedText')),
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-primary', onclick: async () => { await run(() => patch(`/admin/parties/${cur.id}`, { name: name.value, dateLabel: date.value, startsAt: fromLocal(from.value), endsAt: fromLocal(to.value) }), t('guest.nameSaved')); refresh(); } }, t('guest.save')),
            h('button', { class: 'btn ' + (cur.guestOpen ? 'btn-danger' : 'btn-ghost'), onclick: async () => { await run(() => patch(`/admin/parties/${cur.id}`, { guestOpen: !cur.guestOpen })); refresh(); } }, cur.guestOpen ? t('admin.guest.lockAccess') : t('admin.guest.openAccess')),
            h('span', { class: 'badge ' + (cur.open ? 'ok' : 'warn') }, cur.open ? t('admin.party.accessOpen') : t('admin.party.accessClosed'))),
          h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, t('admin.party.qrLink'), cur.joinUrl),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
            if (!(await confirmBox(t('admin.party.rotateConfirm'), t('admin.party.newCode'), true))) return;
            await run(() => post(`/admin/parties/${cur.id}/rotate-code`), t('admin.party.rotated')); refresh();
          } }, t('admin.party.rotate')))),
        panel(t('admin.party.fixedCode'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(fixed), onchange: async (e) => {
            await run(() => put('/admin/fixed-code', { enabled: e.target.checked }), e.target.checked ? t('admin.party.fixedOn') : t('admin.party.fixedOff')); refresh();
          } }), h('span', null, t('admin.party.fixedLabel'))),
          fixed ? [
            h('div', null, t('admin.party.codeLabel'), h('b', { style: { letterSpacing: '.08em' } }, fixed.code)),
            h('div', { class: 'small muted', style: { wordBreak: 'break-all' } }, t('admin.party.qrLink'), fixed.joinUrl),
            h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: async () => {
              if (!(await confirmBox(t('admin.party.rotateFixedConfirm'), t('admin.party.newCode'), true))) return;
              await run(() => post('/admin/fixed-code/rotate'), t('admin.party.rotatedFixed')); refresh();
            } }, t('admin.party.rotateFixed'))),
          ] : null),
        panel(t('admin.party.new'), newPartyForm())),
      list.length > 1 ? h('div', { class: 'table-wrap no-print' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, [t('admin.action.party'), t('admin.party.date'), t('admin.kpi.photos'), t('admin.devices.status'), ''].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, list.map((p) => h('tr', null, h('td', null, h('b', null, p.name)), h('td', null, p.dateLabel), h('td', { class: 'num' }, p.photos),
          h('td', null, p.active ? h('span', { class: 'badge accent' }, t('admin.devices.active')) : h('span', { class: 'badge' }, t('admin.party.archive'))),
          h('td', null, p.active ? null : h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await run(() => patch(`/admin/parties/${p.id}`, { active: true }), t('admin.party.nowActive', { name: p.name })); refresh(); } }, t('admin.party.activate')))))))) : null);
  }

  // ============ Settings ============
  async function einstellungen() {
    const s = await get(`/admin/settings?lang=${currentLanguage()}`);
    const num = (v, min = 0) => h('input', { class: 'input', type: 'number', min, value: v });
    const txt = (v, extra = {}) => h('input', { class: 'input', value: v || '', ...extra });
    const chk = (v) => h('input', { type: 'checkbox', checked: !!v });
    const f = {
      maxCopies: num(s.maxCopies, 1), guestPrintLimit: num(s.guestPrintLimit), guestMailLimit: num(s.guestMailLimit), partyPrintLimit: num(s.partyPrintLimit),
      partyMailLimit: num(s.partyMailLimit), maxRecipients: num(s.maxRecipients, 1), retentionDays: num(s.retentionDays),
      dateRollHour: h('input', { class: 'input', type: 'number', min: 0, max: 23, value: s.dateRollHour }),
      approve: chk(s.approveExternalPrints), ipRetentionDays: num(s.ipRetentionDays), logRetentionDays: num(s.logRetentionDays),
      diskWarn: h('input', { class: 'input', type: 'number', min: 0, max: 90, value: s.diskWarnFreePct }), diskCrit: h('input', { class: 'input', type: 'number', min: 0, max: 90, value: s.diskCritFreePct }),
      diskMail: txt(s.diskWarnMail, { type: 'email', placeholder: s.mail.from || t('admin.set.emptySender') }),
      language: h('select', { class: 'input' }, Object.entries(LANGUAGES).map(([v, text]) => h('option', { value: v, selected: s.language === v }, text))),
      bannerText: txt(s.bannerText, { maxlength: 80 }),
      bannerMode: h('select', { class: 'input' }, [['party', t('admin.set.nameDateTemplate')], ['datum', t('layout.dateOnly')]].map(([v, text]) => h('option', { value: v, selected: s.bannerMode === v }, text))),
      bannerChoice: chk(s.bannerChoice),
      orientation: h('select', { class: 'input' }, [['wahl', t('admin.set.guestsChoose')], ['quer', t('admin.set.alwaysLandscape')], ['hoch', t('admin.set.alwaysPortrait')]].map(([v, text]) => h('option', { value: v, selected: s.orientation === v }, text))),
      defaultOrientation: h('select', { class: 'input' }, [['quer', t('layout.landscape')], ['hoch', t('layout.portrait')]].map(([v, text]) => h('option', { value: v, selected: s.defaultOrientation === v }, text))),
      supplyWarnAt: num(s.supplyWarnAt), printOptions: txt((s.printOptions || []).join(' '), { autocomplete: 'off', spellcheck: 'false' }),
      ssid: txt(s.wifi.ssid), wpass: txt(s.wifi.password, { autocomplete: 'off' }),
      from: txt(s.mail.from, { type: 'email', placeholder: 'foto@example.org' }), subject: txt(s.mail.subject), text: h('textarea', { class: 'input', rows: 5 }, s.mail.text),
      host: txt(s.mail.host, { placeholder: 'smtp.example.org' }), port: num(s.mail.port, 1), secure: chk(s.mail.secure), user: txt(s.mail.user, { autocomplete: 'off' }),
      pass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: s.mail.passSet ? t('admin.set.keptSecret') : '' }),
      impressum: h('textarea', { class: 'input legal-input', rows: 12, maxlength: 12000, spellcheck: 'true' }, (s.legal && s.legal.impressum) || ''),
      datenschutz: h('textarea', { class: 'input legal-input', rows: 18, maxlength: 12000, spellcheck: 'true', placeholder: t('admin.set.privacyEmpty') }, (s.legal && s.legal.datenschutz) || ''),
    };
    // Put a template into a text field. Existing text is only replaced after asking.
    const useTemplate = async (field, text) => {
      if (field.value.trim() && !(await confirmBox(t('admin.set.replaceConfirm'), t('admin.set.replace')))) return;
      field.value = text;
      field.focus();
    };
    // Designs: an empty list in the settings means "all allowed"
    const allowed = new Set(s.designs && s.designs.length ? s.designs : s.allDesigns.map((d) => d.id));
    const designBoxes = s.allDesigns.map((d) => ({ d, box: chk(allowed.has(d.id)) }));
    const fallback = s.overlay === false ? 'ohne' : 'klassisch';
    const defaultDesign = h('select', { class: 'input' }, s.allDesigns.map((d) => h('option', { value: d.id, selected: (s.defaultDesign || fallback) === d.id }, `${designName(d)} (${groupName(d.group)})`)));
    // Defaults of each look (design and logo). They take effect when the look is active.
    const presets = JSON.parse(JSON.stringify(s.themePresets || {}));
    const logos = { ...(s.logos || {}) };
    const presetOf = (id) => presets[id] || (presets[id] = { design: '' });
    const themeDesign = h('select', { class: 'input', onchange: () => { presetOf(ui.theme).design = themeDesign.value; renderPresetNote(); } });
    const presetNote = h('p', { class: 'small muted' });
    function renderPresetNote() {
      const id = presetOf(ui.theme).design;
      // Only an allowed design takes effect (designs.resolve), same as the checkboxes below
      const d = id && designBoxes.some((x) => x.d.id === id && x.box.checked) && s.allDesigns.find((x) => x.id === id);
      presetNote.textContent = d ? t('admin.set.presetWins', { theme: t(`theme.${ui.theme}.name`), design: designName(d) }) : '';
      presetNote.hidden = !d;
    }
    designBoxes.forEach((x) => x.box.addEventListener('change', renderPresetNote));
    const designCard = ({ d, box }) => h('label', { class: 'design-card' },
      h('span', { class: 'design-thumb' },
        h('span', { class: 'design-sample', style: { left: `${d.rect.quer.x * 100}%`, top: `${d.rect.quer.y * 100}%`, width: `${d.rect.quer.w * 100}%`, height: `${d.rect.quer.h * 100}%` } }),
        d.id === 'ohne' ? null : designImg(d)),
      h('span', { class: 'check' }, box, h('span', null, designName(d))),
      h('span', { class: 'small muted' }, groupName(d.group) + (d.logo ? ' · ' + t('admin.set.logoSlot') : '')));
    // Previews of the designs with a logo slot are loaded again when the logo changes
    const logoImgs = [];
    function designImg(d) {
      const src = () => apiUrl(`/api/v1/designs/${d.id}/overlay.png?o=quer&t=${s.bannerMode === 'datum' ? 'datum' : 'party'}${d.logo ? '&theme=' + ui.theme : ''}&v=${Date.now()}`);
      const img = h('img', { src: src(), alt: '', loading: 'lazy' });
      if (d.logo) logoImgs.push(() => { if (img.isConnected) img.src = src(); });
      return img;
    }
    const testTo = h('input', { class: 'input', type: 'email', placeholder: t('admin.set.testPlaceholder'), 'aria-label': t('admin.set.testTo'), style: { maxWidth: '280px' } });
    // Look: the choice shows as a preview on this page right away, but only applies to everyone after "Save"
    const ui = { theme: s.uiTheme || 'standard', accent: s.uiAccent || '', logo: s.logo || '' };
    let shownTheme = ui.theme;
    const savedUi = { ...ui };
    undoPreview = () => applyUi(savedUi);
    const themeGrid = h('div', { class: 'theme-grid', role: 'radiogroup', 'aria-label': t('admin.set.look') });
    const presetTitle = h('h2');
    // Own logo of the shown look: applies right away (not only after "Save"), for the header and the designs with a logo slot
    const logoBox = h('div', { class: 'row' });
    const swatches = h('div', { class: 'swatches' });
    const picker = h('input', { class: 'color', type: 'color', 'aria-label': t('admin.set.ownColor'), oninput: () => { ui.accent = picker.value; renderLook(); } });
    function renderLook() {
      ui.logo = logos[ui.theme] || '';
      applyUi(ui, { remember: false });
      if (shownTheme !== ui.theme) { shownTheme = ui.theme; logoImgs.forEach((f) => f()); }
      themeDesign.replaceChildren(
        h('option', { value: '' }, t('admin.set.presetGeneral')),
        ...s.allDesigns.map((d) => h('option', { value: d.id, selected: presetOf(ui.theme).design === d.id }, `${designName(d)} (${groupName(d.group)})`)));
      themeDesign.value = presetOf(ui.theme).design;
      presetTitle.textContent = t('admin.set.presetTitle', { theme: t(`theme.${ui.theme}.name`) });
      renderPresetNote();
      renderLogo();
      const preset = THEMES.find((th) => th.id === ui.theme) || THEMES[0];
      picker.value = ui.accent || preset.accent;
      themeGrid.replaceChildren(...THEMES.map((th) => h('label', { class: 'theme-card' + (th.id === ui.theme ? ' on' : '') },
        h('input', { type: 'radio', name: 'uiTheme', value: th.id, checked: th.id === ui.theme, onchange: () => { ui.theme = th.id; renderLook(); } }),
        h('span', { class: 'theme-demo', 'aria-hidden': 'true' }, th.demo.map((bg, i) => h('span', { style: { background: bg } },
          h('i', { style: { background: i || th.id !== 'hell' ? (bg === '#FFFFFF' || bg === '#F6F7F9' ? '#D0D5DD' : '#3B4558') : '#D0D5DD', width: '70%' } }),
          h('b', { style: { background: ui.accent || th.accent, width: '55%', borderRadius: th.id === 'terminal' ? '1px' : '4px' } })))),
        h('b', null, t(`theme.${th.id}.name`)), h('span', { class: 'small muted' }, t(`theme.${th.id}.text`)))));
      swatches.replaceChildren(
        h('button', { type: 'button', class: 'swatch swatch-auto', 'aria-pressed': String(!ui.accent), onclick: () => { ui.accent = ''; renderLook(); } }, t('admin.set.templateColor')),
        ...ACCENTS.map((c) => h('button', { type: 'button', class: 'swatch', style: { background: c }, 'aria-label': t('admin.set.accentN', { c }), 'aria-pressed': String(ui.accent.toLowerCase() === c.toLowerCase()), onclick: () => { ui.accent = c; renderLook(); } })),
        picker);
    }
    const logoFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async () => {
      const file = logoFile.files[0];
      logoFile.value = '';
      if (!file) return;
      const r = await run(() => put(`/admin/logo?theme=${ui.theme}`, file), t('admin.set.logoSaved'));
      if (r) setLogo(r);
    } });
    // r = answer of the server: logo of one look and the logo of the active look
    function setLogo(r) {
      logos[r.theme] = r.logo || '';
      ui.logo = logos[ui.theme] || '';
      savedUi.logo = r.active || '';
      applyUi(savedUi);
      if (ui.theme !== savedUi.theme || ui.accent !== savedUi.accent || ui.logo !== savedUi.logo) applyUi(ui, { remember: false }); // keep the unsaved preview
      logoImgs.forEach((f) => f());
      renderLogo();
    }
    function renderLogo() {
      logoBox.replaceChildren(...[
        ui.logo ? h('img', { class: 'logo-preview', src: apiUrl(`/api/v1/logo.png?theme=${ui.theme}&v=${ui.logo}`), alt: t('admin.set.logo') }) : h('span', { class: 'small muted' }, t('admin.set.logoNone')),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => logoFile.click() }, ui.logo ? t('admin.set.logoReplace') : t('admin.set.logoUpload')),
        ui.logo ? h('button', { type: 'button', class: 'btn btn-danger btn-sm', onclick: async () => {
          if (!(await confirmBox(t('admin.set.logoRemoveConfirm'), t('admin.set.logoRemove'), true))) return;
          const r = await run(() => del(`/admin/logo?theme=${ui.theme}`), t('admin.set.logoRemoved'));
          if (r) setLogo(r);
        } }, t('admin.set.logoRemove')) : null,
        logoFile].filter(Boolean));
    }
    renderLook();
    async function save() {
      const r = await saveAll();
      if (r) { savedUi.theme = r.uiTheme; savedUi.accent = r.uiAccent; savedUi.logo = r.logo || ''; applyUi(savedUi); }
      return r;
    }
    async function saveAll() {
      return run(() => put(`/admin/settings?lang=${currentLanguage()}`, {
        maxCopies: f.maxCopies.value, guestPrintLimit: f.guestPrintLimit.value, guestMailLimit: f.guestMailLimit.value, partyPrintLimit: f.partyPrintLimit.value,
        partyMailLimit: f.partyMailLimit.value, maxRecipients: f.maxRecipients.value, retentionDays: f.retentionDays.value,
        dateRollHour: f.dateRollHour.value,
        diskWarnFreePct: f.diskWarn.value, diskCritFreePct: f.diskCrit.value, diskWarnMail: f.diskMail.value.trim(),
        uiTheme: ui.theme, uiAccent: ui.accent, themePresets: presets, language: f.language.value,
        approveExternalPrints: f.approve.checked, ipRetentionDays: f.ipRetentionDays.value, logRetentionDays: f.logRetentionDays.value,
        designs: designBoxes.every((x) => x.box.checked) ? [] : designBoxes.filter((x) => x.box.checked).map((x) => x.d.id),
        defaultDesign: defaultDesign.value, bannerText: f.bannerText.value, bannerMode: f.bannerMode.value, bannerChoice: f.bannerChoice.checked,
        orientation: f.orientation.value, defaultOrientation: f.defaultOrientation.value,
        supplyWarnAt: f.supplyWarnAt.value, printOptions: f.printOptions.value.trim().split(/\s+/).filter(Boolean),
        wifi: { ssid: f.ssid.value, password: f.wpass.value, security: 'WPA' },
        legal: { impressum: f.impressum.value, datenschutz: f.datenschutz.value },
        mail: { from: f.from.value, subject: f.subject.value, text: f.text.value, host: f.host.value, port: f.port.value, secure: f.secure.checked, user: f.user.value, pass: f.pass.value },
      }), t('admin.set.saved'));
    }
    const cloudPanel = h('section', { class: 'panel' });
    const integPanel = h('section', { class: 'panel' });
    const loginPanel = h('section', { class: 'panel' });
    const localPanel = h('section', { class: 'panel' });
    const serverPanel = h('section', { class: 'panel' });
    // Integrations and features: each one switches on and off right away, independent of "Save"
    const SETUP = { login: 'anmeldung', cloud: 'cloud', print: 'abzug', mail: 'mail' };
    function renderIntegrations(list) {
      integPanel.replaceChildren(h('h2', null, t('admin.int.title')),
        h('div', { class: 'integrations' }, list.map((it) => h('div', { class: 'integration' },
          h('div', { class: 'integration-text' },
            h('b', null, t(`admin.int.${it.id}`)),
            it.provider ? h('span', { class: 'small muted' }, ` · ${t(`admin.int.provider.${it.provider}`)}`) : null,
            h('div', { class: 'small muted' }, it.locked ? serverText(it.locked) : t(`admin.int.${it.id}.text`))),
          h('span', { class: 'badge ' + (it.on ? (it.ready ? 'ok' : 'warn') : '') }, it.on ? (it.ready ? t('admin.int.on') : t('admin.int.notReady')) : t('admin.int.off')),
          SETUP[it.id] ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => pick(SETUP[it.id]) }, t('admin.int.setup')) : null,
          h('label', { class: 'switch' },
            h('input', { type: 'checkbox', role: 'switch', checked: it.on, disabled: !!it.locked, 'aria-label': t(`admin.int.${it.id}`), onchange: async (e) => {
              const on = e.target.checked;
              const r = await run(() => put(`/admin/integrations/${it.id}`, { on }), on ? t('admin.int.switchedOn') : t('admin.int.switchedOff'));
              if (!r) { e.target.checked = !on; return; }
              renderIntegrations(r.integrations);
              if (it.id === 'cloud') await renderStorage();
              if (it.id === 'login') renderLogin(loginPanel, await get('/admin/login'), integrationsChanged);
            } }),
            h('span', { class: 'switch-track', 'aria-hidden': 'true' }))))));
    }
    const integrationsChanged = async () => renderIntegrations((await get('/admin/integrations')).integrations);
    // Cloud backup: choose the storage, then the panel of that storage
    const s3Panel = h('section', { class: 'panel' });
    const storageSeg = h('div', { class: 'seg', role: 'group', 'aria-label': t('admin.backup.storage') });
    const storagePanel = h('section', { class: 'panel' }, h('h2', null, t('admin.backup.title')), h('p', { class: 'small muted' }, t('admin.backup.intro')), storageSeg);
    let storage = 'nextcloud';
    function drawStorage() {
      storageSeg.replaceChildren(...[['nextcloud', 'Nextcloud'], ['s3', t('admin.int.provider.s3')]].map(([id, text]) => h('button', { type: 'button', class: storage === id ? 'on' : '', 'aria-pressed': String(storage === id), onclick: () => { storage = id; drawStorage(); } }, text)));
      cloudPanel.hidden = storage !== 'nextcloud';
      s3Panel.hidden = storage !== 's3';
    }
    // The active storage is shown first; after saving, the panel the admin picked stays open
    async function renderStorage(first) {
      const [nc, s3] = await Promise.all([get('/admin/nextcloud'), get('/admin/s3')]);
      if (first) storage = nc.status.provider || 'nextcloud';
      renderCloud(cloudPanel, nc, async () => { await renderStorage(); await integrationsChanged(); });
      renderS3(s3Panel, s3, async () => { await renderStorage(); await integrationsChanged(); });
      drawStorage();
    }
    await renderStorage(true);
    renderLogin(loginPanel, await get('/admin/login'), integrationsChanged);
    renderLocalAdmin(localPanel, await get('/admin/local-admin'));
    renderServer(serverPanel, await get('/admin/server'));
    renderIntegrations((await get('/admin/integrations')).integrations);
    // Submenu: one section at a time. All fields stay loaded, "Save" always saves everything.
    const sections = [
      ['integrationen', t('admin.int.tab'), [integPanel]],
      ['anmeldung', t('admin.login.tab'), [loginPanel, localPanel]],
      ['server', t('admin.server.tab'), [serverPanel]],
      ['gaeste', t('admin.set.tab.guests'), [
        panel(t('admin.set.limits'),
          h('div', { class: 'form-grid' }, field(t('admin.set.maxCopies'), f.maxCopies), field(t('admin.set.guestPrintLimit'), f.guestPrintLimit), field(t('admin.set.guestMailLimit'), f.guestMailLimit),
            field(t('admin.set.partyPrintLimit'), f.partyPrintLimit), field(t('admin.set.partyMailLimit'), f.partyMailLimit), field(t('admin.set.maxRecipients'), f.maxRecipients)),
          h('label', { class: 'check' }, f.approve, h('span', null, t('admin.set.approve'))),
          h('p', { class: 'small muted' }, t('admin.set.limitsNote'))),
        panel(t('admin.set.wifi'),
          h('div', { class: 'form-grid' }, field(t('admin.set.ssid'), f.ssid), field(t('admin.set.wifiPass'), f.wpass)))]],
      ['abzug', t('admin.set.tab.print'), [
        panel(t('admin.set.layoutTitle'),
          h('div', { class: 'form-grid' }, field(t('admin.set.bannerText'), f.bannerText), field(t('admin.set.bannerMode'), f.bannerMode)),
          h('label', { class: 'check' }, f.bannerChoice, h('span', null, t('admin.set.bannerChoice'))),
          h('div', { class: 'form-grid' }, field(t('admin.set.defaultDesign'), defaultDesign), field(t('layout.format'), f.orientation), field(t('admin.set.defaultOrientation'), f.defaultOrientation)),
          presetNote,
          h('div', { class: 'small muted' }, t('admin.set.designsNote')),
          h('div', { class: 'design-grid' }, designBoxes.map(designCard)),
          h('div', { class: 'form-grid' }, field(t('admin.set.dateRollHour'), f.dateRollHour)),
          h('p', { class: 'small muted' }, t('admin.set.dateRollNote'))),
        panel(t('admin.set.supplies'),
          h('div', { class: 'form-grid' }, field(t('admin.set.supplyWarnAt'), f.supplyWarnAt)),
          field(t('admin.set.printOptions'), f.printOptions),
          h('p', { class: 'small muted' }, t('admin.set.suppliesNote')))]],
      ['aussehen', t('admin.set.tab.look'), [
        panel(t('admin.set.lookTitle'),
          h('p', { class: 'small muted' }, t('admin.set.lookNote')),
          themeGrid,
          h('div', { class: 'field' }, t('admin.set.accent')), swatches),
        h('section', { class: 'panel' }, presetTitle,
          h('div', { class: 'form-grid' }, field(t('admin.set.presetDesign'), themeDesign)),
          h('div', { class: 'field' }, t('admin.set.logo')),
          h('p', { class: 'small muted' }, t('admin.set.logoNote')),
          logoBox),
        panel(t('lang.choose'),
          h('div', { class: 'form-grid' }, field(t('admin.set.language'), f.language)))]],
      ['mail', t('admin.action.mail'), [
        panel(t('admin.set.mailTitle'),
          h('div', { class: 'form-grid' }, field(t('admin.set.from'), f.from), field(t('admin.set.subject'), f.subject)),
          field(t('admin.set.mailText'), f.text),
          h('div', { class: 'form-grid' }, field(t('admin.set.smtp'), f.host), field(t('admin.set.port'), f.port), field(t('admin.set.user'), f.user), field(t('admin.set.password'), f.pass)),
          h('label', { class: 'check' }, f.secure, h('span', null, t('admin.set.secure'))),
          h('div', { class: 'row' }, testTo, h('button', { class: 'btn btn-ghost', onclick: async () => {
            if (!(await save())) return;
            await run(() => post('/admin/mail/test', { to: testTo.value.trim(), lang: currentLanguage() }), t('admin.set.testSent'));
          } }, icon('mail', 18), t('admin.set.saveAndTest'))))]],
      ['speicher', t('admin.set.tab.storage'), [
        panel(t('admin.set.diskTitle'),
          h('div', { class: 'small' }, s.disk && s.disk.known ? t('admin.set.diskFree', { free: s.disk.freeText, total: s.disk.totalText, pct: pct(s.disk.freePct) }) : t('admin.set.diskUnknown')),
          h('div', { class: 'form-grid' },
            field(t('admin.set.diskWarn'), f.diskWarn),
            field(t('admin.set.diskCrit'), f.diskCrit),
            field(t('admin.set.diskMail'), f.diskMail)),
          h('p', { class: 'small muted' }, t('admin.set.diskNote'))),
        panel(t('admin.set.retentionTitle'),
          h('div', { class: 'form-grid' },
            field(t('admin.set.retentionDays'), f.retentionDays),
            field(t('admin.set.ipRetentionDays'), f.ipRetentionDays),
            field(t('admin.set.logRetentionDays'), f.logRetentionDays)),
          h('p', { class: 'small muted' }, t('admin.set.retentionNote')))]],
      ['cloud', t('admin.backup.tab'), [h('div', { class: 'stack' }, storagePanel, cloudPanel, s3Panel)]],
      ['recht', t('legal.nav'), [
        panel(t('legal.imprint'),
          h('p', { class: 'small muted' }, t('admin.set.imprintNote')),
          f.impressum,
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => useTemplate(f.impressum, s.legalTemplates.impressum) }, t('admin.set.useTemplate')),
            h('a', { class: 'btn btn-ghost', href: '#/impressum', target: '_blank', rel: 'noopener' }, t('admin.set.viewPage')))),
        panel(t('admin.set.privacyTitle'),
          h('p', { class: 'small muted' }, t('admin.set.privacyNote')),
          f.datenschutz,
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => useTemplate(f.datenschutz, s.legalTemplates.datenschutz) }, t('admin.set.useTemplate')),
            h('a', { class: 'btn btn-ghost', href: '#/datenschutz', target: '_blank', rel: 'noopener' }, t('admin.set.viewPage'))))]],
    ];
    let current = sections[0][0];
    try { const k = sessionStorage.getItem('photobox-einstellungen'); if (sections.some((x) => x[0] === k)) current = k; } catch { /* then the first section */ }
    const bodies = sections.map(([id, , list]) => h('div', { class: 'cols' + (list.length === 1 ? ' cols-one' : ''), id: `set-${id}`, role: 'tabpanel', 'aria-labelledby': `tab-${id}` }, list));
    const tabs = sections.map(([id, label]) => h('button', { type: 'button', class: 'subnav-tab', id: `tab-${id}`, role: 'tab', 'aria-controls': `set-${id}`, onclick: () => pick(id) }, label));
    const jump = h('select', { class: 'input subnav-select', 'aria-label': t('admin.set.section'), onchange: () => pick(jump.value) }, sections.map(([id, label]) => h('option', { value: id }, label)));
    function pick(id) {
      current = id;
      try { sessionStorage.setItem('photobox-einstellungen', id); } catch { /* not a problem */ }
      sections.forEach(([sid], i) => {
        bodies[i].hidden = sid !== id;
        tabs[i].classList.toggle('on', sid === id);
        tabs[i].setAttribute('aria-selected', String(sid === id));
      });
      jump.value = id;
    }
    pick(current);
    show(
      head(pageTitle('einstellungen'), t('admin.set.sub'), h('button', { class: 'btn btn-primary', onclick: save }, t('guest.save'))),
      h('nav', { class: 'subnav', 'aria-label': t('admin.set.sections') }, h('div', { class: 'subnav-tabs', role: 'tablist' }, tabs), jump),
      bodies);
  }

  // ---------- Sign-in: Microsoft Entra ID or any OpenID Connect provider ----------
  function renderLogin(el, c, changed) {
    const fixed = new Set(c.fixed || []);
    const txt = (key, extra = {}) => h('input', { class: 'input', value: c[key] || '', autocomplete: 'off', spellcheck: 'false', disabled: fixed.has(key), title: fixed.has(key) ? t('admin.login.fixed') : '', ...extra });
    let provider = c.provider;
    const f = {
      tenantId: txt('tenantId', { placeholder: '00000000-0000-0000-0000-000000000000' }),
      clientId: txt('clientId'),
      issuer: txt('issuer', { type: 'url', inputmode: 'url', placeholder: 'https://id.example.org/realms/photobox' }),
      clientSecret: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', disabled: fixed.has('clientSecret'), placeholder: fixed.has('clientSecret') ? t('admin.login.fixed') : c.secretSet ? t('admin.set.keptSecret') : t('admin.login.secretOptional') }),
      scopes: txt('scopes'),
      roleClaim: txt('roleClaim', { placeholder: 'groups' }),
      adminRole: txt('adminRole'),
      helperRole: txt('helperRole'),
      label: txt('label', { maxlength: 40, placeholder: 'Keycloak' }),
    };
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const say = (text, bad) => { note.textContent = text; note.style.color = bad ? 'var(--danger)' : 'var(--ok)'; };
    const values = () => {
      const v = { provider };
      for (const k of ['tenantId', 'clientId', 'issuer', 'scopes', 'roleClaim', 'adminRole', 'helperRole', 'label']) if (!fixed.has(k) && (provider === 'oidc' || !['issuer', 'scopes', 'roleClaim', 'label'].includes(k))) v[k] = f[k].value;
      if (provider === 'entra') delete v.roleClaim;
      if (f.clientSecret.value) v.clientSecret = f.clientSecret.value;
      if (fixed.has('provider')) delete v.provider;
      return v;
    };
    async function saveLogin() {
      try { const r = await put('/admin/login', values()); say(t('admin.set.saved')); if (changed) changed(); return r; } catch (e) { say(e.message, true); return null; }
    }
    const providerBtn = (id, text) => h('button', { type: 'button', class: provider === id ? 'on' : '', disabled: fixed.has('provider'), 'aria-pressed': String(provider === id), onclick: () => { provider = id; draw(); } }, text);
    const copy = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => { try { await navigator.clipboard.writeText(c.redirectUri); toast(t('admin.login.copied')); } catch { /* not allowed */ } } }, t('admin.login.copy'));
    function draw() {
      const entra = provider === 'entra';
      mount(el,
        h('h2', null, t('admin.login.title')),
        h('div', { class: 'seg', role: 'group', 'aria-label': t('admin.login.provider') }, providerBtn('entra', t('admin.int.provider.entra')), providerBtn('oidc', t('admin.login.generic'))),
        h('div', { class: 'field' }, t('admin.login.redirect'), h('div', { class: 'row' }, h('code', { class: 'small', style: { wordBreak: 'break-all' } }, c.redirectUri), copy)),
        entra
          ? h('div', { class: 'form-grid' }, field(t('admin.login.tenant'), f.tenantId), field(t('admin.login.clientId'), f.clientId))
          : [
            h('div', { class: 'form-grid' }, field(t('admin.login.issuer'), f.issuer), field(t('admin.login.label'), f.label)),
            h('div', { class: 'form-grid' }, field(t('admin.login.clientId'), f.clientId), field(t('admin.login.secret'), f.clientSecret)),
            h('div', { class: 'form-grid' }, field(t('admin.login.scopes'), f.scopes), field(t('admin.login.roleClaim'), f.roleClaim)),
          ],
        h('div', { class: 'form-grid' }, field(t('admin.login.adminRole'), f.adminRole), field(t('admin.login.helperRole'), f.helperRole)),
        h('p', { class: 'small muted' }, entra ? t('admin.login.entraNote') : t('admin.login.oidcNote')),
        fixed.size ? h('p', { class: 'small muted' }, t('admin.login.fixedNote')) : null,
        !entra && c.secretSet && !fixed.has('clientSecret') ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => { const r = await run(() => put('/admin/login', { clearSecret: true }), t('admin.login.secretRemoved')); if (r) renderLogin(el, r, changed); } }, t('admin.login.removeSecret')) : null,
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => { const r = await saveLogin(); if (r) renderLogin(el, r, changed); } }, t('guest.save')),
          h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => {
            if (!(await saveLogin())) return;
            try { const r = await post('/admin/login/test'); say(t('admin.login.testOk', { issuer: r.issuer })); } catch (e) { say(e.message, true); }
          } }, t('admin.login.saveTest'))),
        note);
    }
    draw();
  }

  // ---------- Server: public address, home network, proxies, time zone ----------
  function renderServer(el, c) {
    const fixed = new Set(c.fixed || []);
    const txt = (key, extra = {}) => h('input', { class: 'input', value: c[key] || '', autocomplete: 'off', spellcheck: 'false', disabled: fixed.has(key), title: fixed.has(key) ? t('setup.fromEnv') : '', ...extra });
    const f = {
      publicUrl: txt('publicUrl', { type: 'url', inputmode: 'url' }),
      lanNetworks: txt('lanNetworks'),
      trustProxy: txt('trustProxy'),
      timezone: txt('timezone', { placeholder: 'Europe/Berlin' }),
    };
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    async function saveServer() {
      const body = {};
      for (const k of Object.keys(f)) if (!fixed.has(k)) body[k] = f[k].value;
      try { const r = await put('/admin/server', body); renderServer(el, r); toast(t('admin.set.saved')); } catch (e) { note.textContent = e.message; note.style.color = 'var(--danger)'; }
    }
    mount(el,
      h('h2', null, t('admin.server.title')),
      field(t('setup.publicUrl'), f.publicUrl),
      h('p', { class: 'small muted' }, t('admin.server.urlNote')),
      h('div', { class: 'form-grid' }, field(t('setup.lanNetworks'), f.lanNetworks), field(t('setup.trustProxy'), f.trustProxy), field(t('setup.timezone'), f.timezone)),
      h('p', { class: 'small muted' }, t('setup.yourAddress', { ip: c.ip || '?', lan: c.lan ? t('setup.yes') : t('setup.no') })),
      fixed.size ? h('p', { class: 'small muted' }, t('setup.fromEnv')) : null,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: saveServer }, t('guest.save'))),
      note);
  }

  // ---------- Local admin password (sign-in from the home network without identity provider) ----------
  function renderLocalAdmin(el, c) {
    const pw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: c.minLength });
    const pw2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const say = (text, bad) => { note.textContent = text; note.style.color = bad ? 'var(--danger)' : 'var(--ok)'; };
    async function setPw() {
      if (pw.value !== pw2.value) return say(t('setup.passwordMismatch'), true);
      try { const r = await put('/admin/local-admin', { password: pw.value }); renderLocalAdmin(el, r); toast(t('admin.local.saved')); } catch (e) { say(e.message, true); }
    }
    async function remove() {
      if (!(await confirmBox(t('admin.local.removeConfirm'), t('admin.local.remove'), true))) return;
      try { const r = await del('/admin/local-admin'); renderLocalAdmin(el, r); toast(t('admin.local.removed')); } catch (e) { say(e.message, true); }
    }
    mount(el,
      h('h2', null, t('admin.local.title')),
      h('p', { class: 'small muted' }, t('admin.local.text')),
      h('div', null, h('span', { class: 'badge' + (c.enabled ? ' ok' : '') }, c.enabled ? t('admin.local.on') : t('admin.local.off'))),
      c.fixed
        ? h('p', { class: 'small muted' }, t('admin.local.fixed'))
        : [
          h('div', { class: 'form-grid' }, field(t('setup.password'), pw), field(t('setup.password2'), pw2)),
          h('p', { class: 'small muted' }, t('setup.localText', { n: c.minLength })),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn btn-primary', onclick: setPw }, c.enabled ? t('admin.local.change') : t('admin.local.set')),
            c.enabled ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: remove }, t('admin.local.remove')) : null),
        ],
      note);
  }

  // ---------- S3: back up photos without banner ----------
  function renderS3(el, data, changed) {
    const c = data.config;
    const st = data.status;
    const txt = (v, extra = {}) => h('input', { class: 'input', value: v || '', autocomplete: 'off', spellcheck: 'false', ...extra });
    const f = {
      enabled: h('input', { type: 'checkbox', checked: c.enabled }),
      endpoint: txt(c.endpoint, { type: 'url', inputmode: 'url', placeholder: 'https://s3.eu-central-1.amazonaws.com' }),
      region: txt(c.region, { placeholder: 'us-east-1' }),
      bucket: txt(c.bucket, { placeholder: 'party-photos' }),
      prefix: txt(c.prefix, { placeholder: t('admin.s3.noPrefix') }),
      accessKeyId: txt(c.accessKeyId),
      secretAccessKey: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', disabled: c.secretFromEnv, placeholder: c.secretFromEnv ? t('admin.s3.secretFromEnv') : c.secretSet ? t('admin.set.keptSecret') : '' }),
      pathStyle: h('input', { type: 'checkbox', checked: c.pathStyle }),
      dayFolders: h('input', { type: 'checkbox', checked: c.dayFolders }),
    };
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const say = (text, bad) => { note.textContent = text; note.style.color = bad ? 'var(--danger)' : 'var(--ok)'; };
    const values = () => ({ enabled: f.enabled.checked, endpoint: f.endpoint.value, region: f.region.value, bucket: f.bucket.value, prefix: f.prefix.value, accessKeyId: f.accessKeyId.value, secretAccessKey: f.secretAccessKey.value, pathStyle: f.pathStyle.checked, dayFolders: f.dayFolders.checked });
    async function saveS3(quiet) {
      try { const r = await put('/admin/s3', values()); f.secretAccessKey.value = ''; if (!quiet) toast(t('admin.s3.saved')); return r; } catch (e) { say(e.message, true); return null; }
    }
    const waiting = st.waiting + st.failed;
    const reload = async () => { if (changed) await changed(); };
    mount(el,
      h('h2', null, t('admin.s3.title')),
      h('label', { class: 'check' }, f.enabled, h('span', null, t('admin.s3.enabled'))),
      h('div', { class: 'form-grid' }, field(t('admin.s3.endpoint'), f.endpoint), field(t('admin.s3.region'), f.region), field(t('admin.s3.bucket'), f.bucket)),
      h('div', { class: 'form-grid' }, field(t('admin.s3.accessKey'), f.accessKeyId), field(t('admin.s3.secretKey'), f.secretAccessKey), field(t('admin.nc.folder'), f.prefix)),
      h('label', { class: 'check' }, f.pathStyle, h('span', null, t('admin.s3.pathStyle'))),
      h('label', { class: 'check' }, f.dayFolders, h('span', null, t('admin.nc.dayFolders'))),
      h('p', { class: 'small muted' }, t('admin.s3.note')),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => {
        say(t('admin.nc.checking'));
        if (!(await saveS3(true))) return;
        try { const r = await post('/admin/s3/test'); say(serverText(r.text)); } catch (e) { say(e.message, true); }
      } }, t('admin.s3.test'))),
      note,
      h('div', { class: 'small' }, c.enabled
        ? t('admin.nc.status', { done: st.done, total: st.photos }) + (waiting ? ` · ${t('admin.nc.waiting', { n: waiting })}` : '') + (st.lastDone ? ` · ${t('admin.nc.last', { time: fmtDateTime(st.lastDone) })}` : '')
        : t('admin.nc.off')),
      c.enabled && st.lastError ? h('div', { class: 'err' }, t('admin.nc.lastError', { error: serverText(st.lastError) })) : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => { if (await saveS3()) await reload(); } }, t('guest.save')),
        c.enabled && waiting ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { await run(() => post('/admin/backup/retry'), t('admin.nc.retrying')); setTimeout(reload, 1500); } }, t('admin.nc.retry')) : null,
        c.enabled && st.done + waiting < st.photos ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { const r = await run(() => post('/admin/backup/backfill')); if (r) { toast(t('admin.nc.queued', { n: r.count })); setTimeout(reload, 1500); } } }, t('admin.nc.backfill')) : null));
  }

  // ---------- Nextcloud: back up photos without banner ----------
  function renderCloud(el, data, changed) {
    const c = data.config;
    const st = data.status;
    const txt = (v, extra = {}) => h('input', { class: 'input', value: v || '', autocomplete: 'off', spellcheck: 'false', ...extra });
    let mode = c.mode;
    const f = {
      enabled: h('input', { type: 'checkbox', checked: c.enabled }),
      url: txt(c.url, { type: 'url', placeholder: 'https://cloud.example.org', inputmode: 'url' }),
      user: txt(c.user, { placeholder: t('admin.nc.username') }),
      pass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', disabled: c.passFromEnv, placeholder: c.passFromEnv ? t('admin.nc.passFromEnv') : c.passSet ? t('admin.set.keptSecret') : t('admin.nc.appPassword') }),
      folder: txt(c.folder, { placeholder: t('admin.nc.noFolder') }),
      dayFolders: h('input', { type: 'checkbox', checked: c.dayFolders }),
      shareUrl: txt(c.shareUrl, { type: 'url', placeholder: 'https://cloud.example.org/s/…' }),
      sharePass: h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: c.sharePassSet ? t('admin.set.keptSecret') : t('admin.nc.sharePassHint') }),
    };
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const browser = h('div', { class: 'folder-browser', hidden: true });
    const say = (text, bad) => { note.textContent = text; note.style.color = bad ? 'var(--danger)' : 'var(--ok)'; };
    const values = () => ({ enabled: f.enabled.checked, mode, url: f.url.value, user: f.user.value, pass: f.pass.value, folder: f.folder.value, dayFolders: f.dayFolders.checked, shareUrl: f.shareUrl.value, sharePass: f.sharePass.value });
    async function saveCloud(quiet) {
      try {
        const r = await put('/admin/nextcloud', values());
        f.pass.value = ''; f.sharePass.value = '';
        // Hint in the empty field: something is saved, but it is never shown
        const kept = t('admin.set.keptSecret');
        if (r.config.passSet && !r.config.passFromEnv) f.pass.setAttribute('placeholder', kept);
        if (r.config.sharePassSet) f.sharePass.setAttribute('placeholder', kept);
        if (!quiet) toast(t('admin.nc.saved'));
        return r;
      } catch (e) { say(e.message, true); return null; }
    }
    async function testLogin() {
      say(t('admin.nc.checking'));
      if (!(await saveCloud(true))) return false;
      try { const r = await post('/admin/nextcloud/test'); say(serverText(r.text)); return true; } catch (e) { say(e.message, true); return false; }
    }
    async function browse(p) {
      browser.hidden = false;
      mount(browser, h('div', { class: 'small muted' }, t('admin.nc.loadingFolders')));
      let r;
      try { r = await get(`/admin/nextcloud/folders?path=${encodeURIComponent(p)}`); } catch (e) { mount(browser, h('div', { class: 'err' }, e.message)); return; }
      mount(browser,
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('b', { style: { wordBreak: 'break-all' } }, r.path ? `/${r.path}` : t('admin.nc.allFolders')),
          h('div', { class: 'row' },
            r.parent !== null ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => browse(r.parent) }, icon('back', 16), t('admin.nc.up')) : null,
            r.path ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => { f.folder.value = r.path; browser.hidden = true; say(t('admin.nc.folderChosen', { path: r.path })); } }, t('admin.nc.takeFolder')) : null,
            h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => { browser.hidden = true; } }, t('common.close')))),
        r.folders.length ? h('div', { class: 'folder-list' }, r.folders.map((d) => h('button', { type: 'button', class: 'folder-row', onclick: () => browse(d.path) },
          h('span', { class: 'folder-name' }, d.name),
          d.shared ? h('span', { class: 'badge info' }, t('admin.nc.shared')) : null,
          d.writable ? null : h('span', { class: 'badge warn' }, t('admin.nc.readOnly')))))
          : h('div', { class: 'small muted' }, t('admin.nc.noSubfolders')));
    }
    const modeBtn = (id, text) => h('button', { type: 'button', class: mode === id ? 'on' : '', 'aria-pressed': String(mode === id), onclick: () => { mode = id; draw(); } }, text);
    const waiting = st.waiting + st.failed;
    function draw() {
      mount(el,
        h('h2', null, t('admin.nc.title')),
        h('label', { class: 'check' }, f.enabled, h('span', null, t('admin.nc.enabled'))),
        h('div', { class: 'seg', role: 'group', 'aria-label': t('admin.nc.mode') }, modeBtn('user', t('admin.nc.withUser')), modeBtn('share', t('admin.nc.withShare'))),
        mode === 'user' ? [
          h('div', { class: 'form-grid' }, field(t('admin.nc.url'), f.url), field(t('admin.set.user'), f.user), field(t('admin.nc.appPassword'), f.pass)),
          h('p', { class: 'small muted' }, t('admin.nc.userNote')),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn btn-ghost', onclick: testLogin }, t('admin.nc.testLogin')),
            h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { if (await testLogin()) browse(''); } }, t('admin.nc.chooseFolder'))),
          note, browser,
          h('div', { class: 'form-grid' }, field(t('admin.nc.folder'), f.folder)),
          h('label', { class: 'check' }, f.dayFolders, h('span', null, t('admin.nc.dayFolders'))),
        ] : [
          h('div', { class: 'form-grid' }, field(t('admin.nc.shareUrl'), f.shareUrl), field(t('admin.nc.sharePass'), f.sharePass)),
          h('p', { class: 'small muted' }, t('admin.nc.shareNote')),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: testLogin }, t('admin.nc.testShare'))),
          note,
        ],
        h('div', { class: 'small' }, c.enabled
          ? t('admin.nc.status', { done: st.done, total: st.photos }) + (waiting ? ` · ${t('admin.nc.waiting', { n: waiting })}` : '') + (st.lastDone ? ` · ${t('admin.nc.last', { time: fmtDateTime(st.lastDone) })}` : '')
          : t('admin.nc.off')),
        c.enabled && st.lastError ? h('div', { class: 'err' }, t('admin.nc.lastError', { error: serverText(st.lastError) })) : null,
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => { if (await saveCloud()) { if (changed) await changed(); else renderCloud(el, await get('/admin/nextcloud')); } } }, t('admin.nc.save')),
          c.enabled && waiting ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { await run(() => post('/admin/nextcloud/retry'), t('admin.nc.retrying')); setTimeout(async () => renderCloud(el, await get('/admin/nextcloud'), changed), 1500); } }, t('admin.nc.retry')) : null,
          c.enabled && st.done + waiting < st.photos ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { const r = await run(() => post('/admin/nextcloud/backfill')); if (r) { toast(t('admin.nc.queued', { n: r.count })); setTimeout(async () => renderCloud(el, await get('/admin/nextcloud'), changed), 1500); } } }, t('admin.nc.backfill')) : null));
    }
    draw();
  }

  const views = { uebersicht, fotos, protokoll, geraete, drucker, party, einstellungen };
  async function refresh() {
    if (!alive) return;
    try { await views[page](); } catch (e) {
      if (e.status === 401) { location.hash = '#/anmelden'; return; }
      show(head(pageTitle(page)), panel(t('admin.failed'), h('div', { class: 'muted' }, e.message), h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost', onclick: refresh }, t('box.tryAgain')))));
    }
  }
  await refresh();
  // The overview keeps itself up to date (only while no dialog is open)
  if (page === 'uebersicht') timer = setInterval(() => { if (!document.querySelector('.modal-bg') && document.visibilityState === 'visible') refresh(); }, 8000);

  return () => { alive = false; clearInterval(timer); if (undoPreview) undoPreview(); };
}
