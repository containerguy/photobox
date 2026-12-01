// Sign in: hosts/helpers via OpenID Connect (Microsoft Entra ID or another provider), the box tablet via pairing code.
import { h, mount, logo, icon, legalLinks } from '../ui.js';
import { t, serverText } from '../i18n.js';
import { get, post, setToken, apiUrl } from '../api.js';

export default async function anmelden(root, { params }) {
  let info = null;
  try { info = await get('/info'); } catch { /* offline */ }
  if (info && info.user && !params.get('fehler')) { location.hash = '#/admin'; return; }
  if (info && info.setup) { location.hash = '#/setup'; return; }
  const login = (info && info.login) || {};
  // Error message from the sign-in redirect (English from the server, shown in the UI language)
  const fehler = params.get('fehler') ? serverText(params.get('fehler')) : '';
  const ms = login.provider !== 'oidc';
  const ssoName = login.label || t('signin.ssoDefault');
  const ssoTitle = ms ? t('signin.withMicrosoft') : t('signin.withSso', { name: ssoName });

  // ---- Pair the box ----
  const pairErr = h('div', { class: 'err', role: 'alert' });
  const pairCode = h('input', { class: 'input', id: 'pair', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: t('signin.sixDigits'), style: { fontSize: '22px', letterSpacing: '.2em', textAlign: 'center' } });
  async function pair(e) {
    e.preventDefault();
    pairErr.textContent = '';
    try {
      const r = await post('/devices/pair', { code: pairCode.value }, { noDevice: true });
      setToken(r.token);
      location.hash = '#/box';
    } catch (ex) { pairErr.textContent = ex.message; }
  }

  // ---- Emergency access (only visible in the home network) ----
  const emErr = h('div', { class: 'err', role: 'alert' });
  const emPass = h('input', { class: 'input', id: 'empass', type: 'password', autocomplete: 'current-password' });
  async function emergency(e) {
    e.preventDefault();
    emErr.textContent = '';
    try {
      await post('/auth/emergency', { password: emPass.value }, { noDevice: true });
      location.hash = '#/admin';
    } catch (ex) { emErr.textContent = ex.message; }
  }

  mount(root,
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-inner' },
        h('a', { class: 'brand', href: '#/' }, logo(), t('app.name')),
        h('a', { class: 'btn btn-sm', href: '#/' }, t('signin.toStart'))),
      h('div', { class: 'hero' },
        h('h1', null, t('signin.title')),
        h('p', null, t('signin.guestsNoLogin')))),
    h('main', { class: 'page' },
      fehler ? h('div', { class: 'card', role: 'alert', style: { borderColor: '#F1C0C0', color: 'var(--danger)', fontWeight: 600 } }, fehler) : null,
      h('div', { class: 'cards' },
        h('section', { class: 'card' },
          h('div', { class: 'kicker' }, t('signin.hostsHelpers')),
          h('h2', null, ssoTitle),
          h('p', { class: 'muted' }, ms ? t('signin.microsoftText') : t('signin.ssoText', { name: ssoName })),
          login.oidc || login.entra
            ? h('a', { class: 'btn btn-dark btn-block', href: apiUrl('/api/v1/auth/login') }, ms ? msLogo() : icon('shield', 18), ssoTitle)
            : h('div', { class: 'badge warn', style: { whiteSpace: 'normal', padding: '10px 12px', borderRadius: '10px' } }, t('signin.ssoMissing')),
          h('ul', { class: 'small muted', style: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('li', null, h('b', null, t('signin.adminRole')), t('signin.adminRights')),
            h('li', null, h('b', null, t('signin.helperRole')), t('signin.helperRights')))),
        h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, t('signin.tablet')),
          h('h2', null, t('signin.pairTablet')),
          h('p', { class: 'muted' }, t('signin.pairText')),
          h('form', { onsubmit: pair, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('label', { class: 'field', for: 'pair' }, t('signin.pairCode')), pairCode,
            h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, icon('camera', 20), t('signin.pairTablet')), pairErr)),
        login.emergency ? h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, t('signin.homeOnly')),
          h('h2', null, t('signin.emergency')),
          h('p', { class: 'muted' }, t('signin.emergencyText')),
          h('form', { onsubmit: emergency, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('label', { class: 'field', for: 'empass' }, t('signin.emergencyPassword')), emPass,
            h('button', { class: 'btn btn-ghost btn-block', type: 'submit' }, icon('shield', 20), t('signin.title')), emErr)) : null),
      legalLinks()));
}

function msLogo() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', 18); svg.setAttribute('height', 18); svg.setAttribute('viewBox', '0 0 21 21'); svg.setAttribute('aria-hidden', 'true');
  [[1, 1, '#F25022'], [11, 1, '#7FBA00'], [1, 11, '#00A4EF'], [11, 11, '#FFB900']].forEach(([x, y, c]) => {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', 9); r.setAttribute('height', 9); r.setAttribute('fill', c);
    svg.appendChild(r);
  });
  return svg;
}
