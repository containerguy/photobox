// Public start page. Deliberately shows NO party code (it is only on the poster at the venue).
import { h, mount, logo, icon, legalLinks } from '../ui.js';
import { t } from '../i18n.js';
import { get, post, setToken, savedName } from '../api.js';
import { applyUi } from '../theme.js';

export default async function start(root) {
  let info = null;
  try { info = await get('/info'); } catch { /* offline */ }
  if (info && info.ui) applyUi(info.ui);
  // New installation: the installer comes first
  if (info && info.setup) { location.hash = '#/setup'; return; }
  const party = info && info.party;
  const err = h('div', { class: 'err', role: 'alert' });
  const code = h('input', { class: 'input', id: 'code', autocomplete: 'off', autocapitalize: 'characters', placeholder: t('start.codePlaceholder'), maxlength: 8, style: { fontSize: '22px', letterSpacing: '.1em', textAlign: 'center' } });

  async function join(e) {
    e.preventDefault();
    err.textContent = '';
    try {
      const r = await post('/devices/join', { code: code.value, name: savedName() }, { noDevice: true });
      if (r.token) setToken(r.token);
      location.hash = '#/gast';
    } catch (ex) { err.textContent = ex.message; }
  }

  mount(root,
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-inner' },
        h('a', { class: 'brand', href: '#/' }, logo(), t('app.name')),
        h('a', { class: 'btn btn-sm', href: '#/anmelden' }, t('start.signIn'))),
      h('div', { class: 'hero' },
        h('h1', null, party ? `${party.name} · ${party.dateLabel}` : t('app.name')),
        h('p', null, info && info.box === false ? t('start.introPhone') : t('start.introBox')))),
    h('main', { class: 'page' },
      h('div', { class: 'cards' },
        h('section', { class: 'card' },
          h('div', { class: 'kicker' }, t('start.forGuests')),
          h('h2', null, t('start.ownPhone')),
          h('p', { class: 'muted' }, t('start.scanQr')),
          info && info.user ? h('a', { class: 'btn btn-primary btn-block', href: '#/gast' }, t('start.openGuest'))
            : h('form', { onsubmit: join, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('label', { class: 'field', for: 'code' }, t('start.partyCode')), code,
              h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, t('start.go')), err)),
        info && info.box === false ? null : h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, t('start.forBox')),
          h('h2', null, t('start.boxTitle')),
          h('p', { class: 'muted' }, t('start.boxText')),
          h('a', { class: 'btn btn-dark btn-block', href: '#/box' }, icon('camera', 20), t('start.openBox')),
          h('p', { class: 'small muted' }, t('start.homeScreenTip'))),
        h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, t('start.forHosts')),
          h('h2', null, t('start.adminTitle')),
          h('p', { class: 'muted' }, t('start.adminText')),
          h('a', { class: 'btn btn-ghost btn-block', href: '#/anmelden' }, t('start.signIn')))),
      h('section', { class: 'card', style: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' } },
        h('div', null, h('h2', { style: { fontSize: '16px' } }, t('start.forDevelopers')),
          h('p', { class: 'small muted', style: { marginTop: '4px' } }, t('start.restApi'))),
        h('a', { href: '/api/v1/openapi.json', class: 'small', style: { fontWeight: 600 } }, t('start.openApi'))),
      legalLinks()));
}
