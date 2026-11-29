// Öffentliche Startseite. Zeigt bewusst KEINEN Party-Code (der steht nur auf dem Aushang vor Ort).
import { h, mount, logo, icon, legalLinks } from '../ui.js';
import { get, post, setToken, savedName } from '../api.js';
import { applyUi } from '../theme.js';

export default async function start(root) {
  let info = null;
  try { info = await get('/info'); } catch { /* offline */ }
  if (info && info.ui) applyUi(info.ui);
  const party = info && info.party;
  const err = h('div', { class: 'err', role: 'alert' });
  const code = h('input', { class: 'input', id: 'code', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'z. B. K7Q-4MZ', maxlength: 8, style: { fontSize: '22px', letterSpacing: '.1em', textAlign: 'center' } });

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
        h('a', { class: 'brand', href: '#/' }, logo(), 'Fotobox'),
        h('a', { class: 'btn btn-sm', href: '#/anmelden' }, 'Anmelden')),
      h('div', { class: 'hero' },
        h('h1', null, party ? `${party.name} · ${party.dateLabel}` : 'Fotobox'),
        h('p', null, info && info.box === false ? 'Foto machen, sofort ausdrucken, aufs Handy laden oder per Mail schicken. Mit dem eigenen Handy.' : 'Foto machen, sofort ausdrucken, aufs Handy laden oder per Mail schicken. Mit dem eigenen Handy oder an der Fotobox.'))),
    h('main', { class: 'page' },
      h('div', { class: 'cards' },
        h('section', { class: 'card' },
          h('div', { class: 'kicker' }, 'Für Gäste'),
          h('h2', null, 'Mit dem eigenen Handy'),
          h('p', { class: 'muted' }, 'Scanne den QR-Code an der Fotobox. Oder gib hier den Party-Code vom Aushang ein.'),
          info && info.user ? h('a', { class: 'btn btn-primary btn-block', href: '#/gast' }, 'Gästeseite öffnen')
            : h('form', { onsubmit: join, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('label', { class: 'field', for: 'code' }, 'Party-Code'), code,
              h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Los geht’s'), err)),
        info && info.box === false ? null : h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, 'Für die Fotobox'),
          h('h2', null, 'Box-Ansicht fürs Tablet'),
          h('p', { class: 'muted' }, 'Live-Bild, Countdown, Drucken, Mail und QR-Code zum Herunterladen. Das Tablet wird einmalig mit einem Kopplungscode aus dem Admin-Bereich freigeschaltet.'),
          h('a', { class: 'btn btn-dark btn-block', href: '#/box' }, icon('camera', 20), 'Box-Ansicht öffnen'),
          h('p', { class: 'small muted' }, 'Tipp: Im Browser „Zum Home-Bildschirm“ wählen, dann läuft die Fotobox wie eine App im Vollbild.')),
        h('section', { class: 'card' },
          h('div', { class: 'kicker', style: { color: 'var(--muted)' } }, 'Für Gastgeber'),
          h('h2', null, 'Verwaltung'),
          h('p', { class: 'muted' }, 'Fotos, Nachdruck, Protokoll, Geräte, Drucker und Party-Einstellungen. Anmeldung mit dem Microsoft-Konto.'),
          h('a', { class: 'btn btn-ghost btn-block', href: '#/anmelden' }, 'Anmelden'))),
      h('section', { class: 'card', style: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' } },
        h('div', null, h('h2', { style: { fontSize: '16px' } }, 'Für Entwickler'),
          h('p', { class: 'small muted', style: { marginTop: '4px' } }, 'REST-API unter /api/v1')),
        h('a', { href: '/api/v1/openapi.json', class: 'small', style: { fontWeight: 600 } }, 'API-Beschreibung (OpenAPI)')),
      legalLinks()));
}
