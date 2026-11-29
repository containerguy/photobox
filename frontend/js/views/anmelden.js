// Anmelden: Gastgeber/Helfer über Microsoft (Entra ID), Box-Tablet über Kopplungscode.
import { h, mount, logo, icon, legalLinks } from '../ui.js';
import { get, post, setToken, apiUrl } from '../api.js';

export default async function anmelden(root, { params }) {
  let info = null;
  try { info = await get('/info'); } catch { /* offline */ }
  if (info && info.user && !params.get('fehler')) { location.hash = '#/admin'; return; }
  const login = (info && info.login) || {};
  const fehler = params.get('fehler');

  // ---- Box koppeln ----
  const pairErr = h('div', { class: 'err', role: 'alert' });
  const pairCode = h('input', { class: 'input', id: 'pair', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '6 Ziffern', style: { fontSize: '22px', letterSpacing: '.2em', textAlign: 'center' } });
  async function pair(e) {
    e.preventDefault();
    pairErr.textContent = '';
    try {
      const r = await post('/devices/pair', { code: pairCode.value }, { noDevice: true });
      setToken(r.token);
      location.hash = '#/box';
    } catch (ex) { pairErr.textContent = ex.message; }
  }

  // ---- Notfall-Zugang (nur im Heimnetz sichtbar) ----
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
        h('a', { class: 'brand', href: '#/' }, logo(), 'Fotobox'),
        h('a', { class: 'btn btn-sm', href: '#/' }, 'Zur Startseite')),
      h('div', { class: 'hero' },
        h('h1', null, 'Anmelden'),
        h('p', null, 'Gäste brauchen keine Anmeldung. Sie scannen einfach den QR-Code an der Fotobox.'))),
    h('main', { class: 'page' },
      fehler ? h('div', { class: 'card', role: 'alert', style: { borderColor: '#F1C0C0', color: 'var(--danger)', fontWeight: 600 } }, fehler) : null,
      h('div', { class: 'cards' },
        h('section', { class: 'card' },
          h('div', { class: 'kicker' }, 'Gastgeber und Helfer'),
          h('h2', null, 'Mit Microsoft anmelden'),
          h('p', { class: 'muted' }, 'Die Anmeldung läuft über dein Microsoft-Konto (Entra ID). Was du darfst, hängt von deiner Rolle ab.'),
          login.entra
            ? h('a', { class: 'btn btn-dark btn-block', href: apiUrl('/api/v1/auth/login') }, msLogo(), 'Mit Microsoft anmelden')
            : h('div', { class: 'badge warn', style: { whiteSpace: 'normal', padding: '10px 12px', borderRadius: '10px' } }, 'Die Microsoft-Anmeldung ist auf dem Server noch nicht eingerichtet (tenantId und clientId in config.json).'),
          h('ul', { class: 'small muted', style: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('li', null, h('b', null, 'Admin: '), 'alles. Fotos, Protokoll, Geräte, Drucker, Party, Einstellungen.'),
            h('li', null, h('b', null, 'Helfer: '), 'Übersicht, Fotos ansehen und nachdrucken.'))),
        h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, 'Fotobox-Tablet'),
          h('h2', null, 'Tablet koppeln'),
          h('p', { class: 'muted' }, 'Den Kopplungscode erzeugt ein Admin unter „Geräte“. Er gilt 10 Minuten und nur einmal.'),
          h('form', { onsubmit: pair, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('label', { class: 'field', for: 'pair' }, 'Kopplungscode'), pairCode,
            h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, icon('camera', 20), 'Tablet koppeln'), pairErr)),
        login.emergency ? h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, 'Nur im Heimnetz'),
          h('h2', null, 'Notfall-Zugang'),
          h('p', { class: 'muted' }, 'Falls Microsoft nicht erreichbar ist. Funktioniert nur aus dem eigenen Netz.'),
          h('form', { onsubmit: emergency, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('label', { class: 'field', for: 'empass' }, 'Notfall-Passwort'), emPass,
            h('button', { class: 'btn btn-ghost btn-block', type: 'submit' }, icon('shield', 20), 'Anmelden'), emErr)) : null),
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
