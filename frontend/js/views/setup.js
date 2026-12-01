// First-use installer (#/setup?code=…): asks once for the most important settings of a new installation.
// Every call needs the setup code from the server log, so only whoever runs the server can finish it.
import { h, mount, logo, icon, toast } from '../ui.js';
import { t, LANGUAGES, loadLanguage, currentLanguage } from '../i18n.js';
import { get, post } from '../api.js';

const field = (label, input, hint) => h('label', { class: 'field' }, label, input, hint ? h('span', { class: 'small muted' }, hint) : null);

export default async function setup(root, { params }) {
  let state = null;
  try { state = await get('/setup'); } catch { /* offline: show the form, the server answers later */ }
  if (state && !state.pending) { location.hash = '#/anmelden'; return; }

  let step = 0;
  let start = null; // answer of /setup/check
  const v = {
    code: (params.get('code') || '').toUpperCase(),
    language: currentLanguage(),
    partyName: '',
    password: '',
    password2: '',
    useOidc: false,
    oidc: { provider: 'entra', tenantId: '', clientId: '', issuer: '', clientSecret: '', label: '' },
    features: { print: true, mail: true, box: true },
    mail: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
    server: { publicUrl: '', trustProxy: '', lanNetworks: '', timezone: '' },
    printer: { host: '', name: '' },
    backup: {
      provider: 'none',
      nextcloud: { url: '', user: '', pass: '', folder: 'Photobox' },
      s3: { endpoint: '', region: 'eu-central-1', bucket: '', prefix: 'Photobox', accessKeyId: '', secretAccessKey: '', pathStyle: true },
    },
  };
  const err = h('div', { class: 'err', role: 'alert' });
  const STEPS = ['code', 'basics', 'server', 'access', 'features', 'extras', 'finish'];
  const fixedServer = (k) => !!(start && start.server && start.server.fixed.includes(k));
  const publicUrl = () => String(v.server.publicUrl || '').replace(/\/+$/, '');

  const input = (obj, key, extra = {}) => h('input', {
    class: 'input', value: obj[key] == null ? '' : String(obj[key]), autocomplete: 'off', spellcheck: 'false', ...extra,
    oninput: (e) => { err.textContent = ''; obj[key] = extra.type === 'number' ? Number(e.target.value) : e.target.value; },
  });
  const check = (obj, key, label, onchange) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; if (onchange) onchange(); } }),
    h('span', null, label));

  async function checkCode() {
    start = await post('/setup/check', { code: v.code }, { noDevice: true });
    v.partyName = v.partyName || start.partyName || '';
    if (start.features) Object.assign(v.features, start.features);
    if (start.oidc && start.oidc.provider) v.oidc.provider = start.oidc.provider;
    if (start.localAdmin && start.localAdmin.fixed) v.password = '';
    if (start.server) {
      for (const k of ['publicUrl', 'trustProxy', 'lanNetworks', 'timezone']) if (!v.server[k]) v.server[k] = start.server[k] || '';
      // Not set yet: the address this page was opened with is the best guess
      if (!fixedServer('publicUrl') && /photobox\.example\.org/.test(v.server.publicUrl)) v.server.publicUrl = location.origin;
      if (!v.server.timezone) { try { v.server.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* old browser */ } }
    }
  }

  function validate() {
    if (STEPS[step] === 'server' && !/^https?:\/\/[^/\s]+/.test(publicUrl())) return t('setup.needUrl');
    if (STEPS[step] === 'access') {
      const fixedPw = start && start.localAdmin && start.localAdmin.fixed;
      if (v.password && v.password !== v.password2) return t('setup.passwordMismatch');
      if (v.password && v.password.length < 10) return t('setup.passwordShort');
      if (!v.password && !fixedPw && !v.useOidc) return t('setup.needAccess');
      if (v.useOidc && !v.oidc.clientId) return t('setup.needClientId');
    }
    return '';
  }

  async function next(e) {
    if (e) e.preventDefault();
    err.textContent = '';
    const bad = validate();
    if (bad) { err.textContent = bad; return; }
    try {
      if (STEPS[step] === 'code') await checkCode();
      if (STEPS[step] === 'finish') return await finish();
      step += 1;
      draw();
    } catch (ex) { err.textContent = ex.message; }
  }

  async function finish() {
    const body = { code: v.code, language: v.language, partyName: v.partyName, features: v.features };
    if (v.password) body.password = v.password;
    if (v.useOidc) {
      const o = v.oidc;
      body.oidc = o.provider === 'entra'
        ? { provider: 'entra', tenantId: o.tenantId, clientId: o.clientId }
        : { provider: 'oidc', issuer: o.issuer, clientId: o.clientId, clientSecret: o.clientSecret, label: o.label };
    }
    if (v.features.mail && v.mail.host) body.mail = v.mail;
    body.server = {};
    for (const k of ['publicUrl', 'trustProxy', 'lanNetworks', 'timezone']) if (!fixedServer(k)) body.server[k] = v.server[k];
    if (v.features.print && v.printer.host.trim()) body.printer = { host: v.printer.host.trim(), name: v.printer.name };
    if (v.backup.provider !== 'none') body.backup = { provider: v.backup.provider, ...v.backup[v.backup.provider] };
    const r = await post('/setup', body, { noDevice: true });
    toast(t('setup.done'));
    location.hash = r.next === 'admin' ? '#/admin' : '#/anmelden';
  }

  async function chooseLanguage(code) {
    v.language = code;
    try { localStorage.setItem('photobox-lang', code); } catch { /* private mode */ }
    await loadLanguage(code).catch(() => {});
    draw();
  }

  // ---- Steps ----
  function stepCode() {
    return [
      h('h2', null, t('setup.codeTitle')),
      h('p', { class: 'muted' }, t('setup.codeText')),
      h('pre', { class: 'small', style: { whiteSpace: 'pre-wrap', margin: 0 } }, 'docker logs photobox 2>&1 | grep -A1 Setup\npodman logs photobox 2>&1 | grep -A1 Setup'),
      field(t('setup.code'), input(v, 'code', { id: 'setup-code', autocapitalize: 'characters', maxlength: 20, style: { fontSize: '20px', letterSpacing: '.1em', textAlign: 'center' } })),
    ];
  }

  function stepBasics() {
    const lang = h('select', { class: 'input', onchange: (e) => chooseLanguage(e.target.value) },
      Object.entries(LANGUAGES).map(([code, name]) => h('option', { value: code, selected: code === v.language }, name)));
    return [
      h('h2', null, t('setup.basicsTitle')),
      field(t('setup.language'), lang, t('setup.languageHint')),
      field(t('setup.partyName'), input(v, 'partyName', { maxlength: 80, placeholder: t('setup.partyPlaceholder') }), t('setup.partyHint')),
    ];
  }

  function stepServer() {
    const fx = (k, extra = {}) => input(v.server, k, { disabled: fixedServer(k), title: fixedServer(k) ? t('setup.fromEnv') : '', ...extra });
    const anyFixed = start && start.server && start.server.fixed.length;
    return [
      h('h2', null, t('setup.serverTitle')),
      h('p', { class: 'muted' }, t('setup.serverText')),
      field(t('setup.publicUrl'), fx('publicUrl', { type: 'url', inputmode: 'url', placeholder: 'https://photobox.example.org' }), t('setup.publicUrlHint')),
      h('div', { class: 'form-grid' },
        field(t('setup.lanNetworks'), fx('lanNetworks', { placeholder: '192.168.1.0/24' }), t('setup.lanHint')),
        field(t('setup.trustProxy'), fx('trustProxy', { placeholder: 'loopback, uniquelocal' }), t('setup.proxyHint'))),
      field(t('setup.timezone'), fx('timezone', { placeholder: 'Europe/Berlin' })),
      start ? h('p', { class: 'small muted' }, t('setup.yourAddress', { ip: start.ip || '?', lan: start.lan ? t('setup.yes') : t('setup.no') })) : null,
      anyFixed ? h('p', { class: 'small muted' }, t('setup.fromEnv')) : null,
    ];
  }

  function stepExtras() {
    const note = h('div', { class: 'small', 'aria-live': 'polite' });
    const printerBox = v.features.print ? [
      h('h3', null, t('setup.printerTitle')),
      h('p', { class: 'small muted' }, t('setup.printerText')),
      h('div', { class: 'form-grid' },
        field(t('setup.printerHost'), input(v.printer, 'host', { placeholder: '192.168.1.50', inputmode: 'url' })),
        field(t('setup.printerName'), input(v.printer, 'name', { placeholder: 'SELPHY CP1500', maxlength: 40 }))),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => {
        note.style.color = ''; note.textContent = t('setup.printerChecking');
        try {
          const r = await post('/setup/printer', { code: v.code, host: v.printer.host }, { noDevice: true });
          note.style.color = 'var(--ok)'; note.textContent = t('setup.printerOk', { model: r.model || r.uri });
        } catch (ex) { note.style.color = 'var(--danger)'; note.textContent = ex.message; }
      } }, t('setup.printerCheck'))),
      note,
    ] : [];
    const cloudBox = h('div', { class: 'stack' });
    const seg = (id, text) => h('button', { type: 'button', class: v.backup.provider === id ? 'on' : '', 'aria-pressed': String(v.backup.provider === id), onclick: () => { v.backup.provider = id; drawCloud(); } }, text);
    function drawCloud() {
      const nc = v.backup.nextcloud;
      const s3 = v.backup.s3;
      cloudBox.replaceChildren(
        h('div', { class: 'seg', role: 'group', 'aria-label': t('setup.cloudTitle') }, seg('none', t('setup.cloudNone')), seg('nextcloud', 'Nextcloud'), seg('s3', 'S3')),
        ...(v.backup.provider === 'nextcloud' ? [
          h('div', { class: 'form-grid' },
            field(t('setup.ncUrl'), input(nc, 'url', { type: 'url', placeholder: 'https://cloud.example.org' })),
            field(t('setup.ncFolder'), input(nc, 'folder'))),
          h('div', { class: 'form-grid' },
            field(t('admin.set.user'), input(nc, 'user')),
            field(t('setup.ncPass'), input(nc, 'pass', { type: 'password', autocomplete: 'new-password' }))),
        ] : []),
        ...(v.backup.provider === 's3' ? [
          h('div', { class: 'form-grid' },
            field(t('admin.s3.endpoint'), input(s3, 'endpoint', { type: 'url', placeholder: 'https://s3.eu-central-1.amazonaws.com' })),
            field(t('admin.s3.region'), input(s3, 'region')),
            field(t('admin.s3.bucket'), input(s3, 'bucket', { placeholder: 'party-photos' }))),
          h('div', { class: 'form-grid' },
            field(t('admin.s3.accessKey'), input(s3, 'accessKeyId')),
            field(t('admin.s3.secretKey'), input(s3, 'secretAccessKey', { type: 'password', autocomplete: 'new-password' })),
            field(t('setup.ncFolder'), input(s3, 'prefix'))),
          check(s3, 'pathStyle', t('admin.s3.pathStyle')),
        ] : []),
        v.backup.provider !== 'none' ? h('p', { class: 'small muted' }, t('setup.cloudNote')) : null);
    }
    drawCloud();
    return [
      h('h2', null, t('setup.extrasTitle')),
      h('p', { class: 'muted' }, t('setup.extrasText')),
      printerBox,
      h('h3', null, t('setup.cloudTitle')),
      cloudBox,
    ];
  }

  function stepAccess() {
    const la = (start && start.localAdmin) || {};
    const oidcBox = h('div', { class: 'stack', hidden: !v.useOidc });
    const providerBtn = (id, text) => h('button', { type: 'button', class: v.oidc.provider === id ? 'on' : '', 'aria-pressed': String(v.oidc.provider === id), onclick: () => { v.oidc.provider = id; drawOidc(); } }, text);
    function drawOidc() {
      oidcBox.hidden = !v.useOidc;
      const entra = v.oidc.provider === 'entra';
      oidcBox.replaceChildren(
        h('div', { class: 'seg', role: 'group', 'aria-label': t('admin.login.provider') }, providerBtn('entra', t('admin.int.provider.entra')), providerBtn('oidc', t('admin.login.generic'))),
        h('div', { class: 'field' }, t('admin.login.redirect'), h('code', { class: 'small', style: { wordBreak: 'break-all' } }, `${publicUrl()}/api/v1/auth/callback`)),
        ...(entra
          ? [h('div', { class: 'form-grid' }, field(t('admin.login.tenant'), input(v.oidc, 'tenantId', { placeholder: '00000000-0000-0000-0000-000000000000' })), field(t('admin.login.clientId'), input(v.oidc, 'clientId')))]
          : [
            h('div', { class: 'form-grid' }, field(t('admin.login.issuer'), input(v.oidc, 'issuer', { type: 'url', inputmode: 'url', placeholder: 'https://id.example.org/realms/photobox' })), field(t('admin.login.label'), input(v.oidc, 'label', { maxlength: 40, placeholder: 'Keycloak' }))),
            h('div', { class: 'form-grid' }, field(t('admin.login.clientId'), input(v.oidc, 'clientId')), field(t('admin.login.secret'), input(v.oidc, 'clientSecret', { type: 'password', autocomplete: 'new-password', placeholder: t('admin.login.secretOptional') }))),
          ]),
        h('p', { class: 'small muted' }, t('setup.oidcNote')));
    }
    drawOidc();
    return [
      h('h2', null, t('setup.accessTitle')),
      h('p', { class: 'muted' }, t('setup.accessText')),
      h('h3', null, t('setup.localTitle')),
      la.fixed
        ? h('p', { class: 'small muted' }, t('setup.localFixed'))
        : [
          h('p', { class: 'small muted' }, t('setup.localText', { n: la.minLength || 10 })),
          h('div', { class: 'form-grid' },
            field(t('setup.password'), input(v, 'password', { type: 'password', autocomplete: 'new-password', minlength: 10 })),
            field(t('setup.password2'), input(v, 'password2', { type: 'password', autocomplete: 'new-password' }))),
          start && !start.lan ? h('p', { class: 'small', style: { color: 'var(--warn, #B54708)' } }, t('setup.notLan')) : null,
        ],
      h('h3', null, t('setup.oidcTitle')),
      check(v, 'useOidc', t('setup.useOidc'), drawOidc),
      oidcBox,
    ];
  }

  function stepFeatures() {
    const mailBox = h('div', { class: 'stack' });
    function drawMail() {
      mailBox.hidden = !v.features.mail;
      mailBox.replaceChildren(
        h('p', { class: 'small muted' }, t('setup.mailText')),
        h('div', { class: 'form-grid' },
          field(t('admin.set.smtp'), input(v.mail, 'host', { placeholder: 'smtp.example.org' })),
          field(t('admin.set.port'), input(v.mail, 'port', { type: 'number', min: 1, max: 65535 })),
          field(t('admin.set.from'), input(v.mail, 'from', { type: 'email', placeholder: 'photobox@example.org' }))),
        h('div', { class: 'form-grid' },
          field(t('admin.set.user'), input(v.mail, 'user')),
          field(t('admin.set.password'), input(v.mail, 'pass', { type: 'password', autocomplete: 'new-password' }))),
        check(v.mail, 'secure', t('admin.set.secure')));
    }
    drawMail();
    return [
      h('h2', null, t('setup.featuresTitle')),
      h('p', { class: 'muted' }, t('setup.featuresText')),
      check(v.features, 'box', t('setup.feature.box')),
      check(v.features, 'print', t('setup.feature.print')),
      check(v.features, 'mail', t('setup.feature.mail'), drawMail),
      mailBox,
    ];
  }

  function stepFinish() {
    const yes = (b) => (b ? t('setup.on') : t('setup.off'));
    const row = (k, val) => h('li', null, h('b', null, k + ': '), val);
    return [
      h('h2', null, t('setup.finishTitle')),
      h('ul', { class: 'muted', style: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px' } },
        row(t('setup.language'), LANGUAGES[v.language] || v.language),
        row(t('setup.partyName'), v.partyName || '–'),
        row(t('setup.publicUrl'), publicUrl()),
        row(t('setup.localTitle'), yes(!!v.password || (start && start.localAdmin && start.localAdmin.fixed))),
        row(t('setup.oidcTitle'), v.useOidc ? (v.oidc.provider === 'entra' ? t('admin.int.provider.entra') : (v.oidc.label || v.oidc.issuer)) : t('setup.off')),
        row(t('setup.feature.box'), yes(v.features.box)),
        row(t('setup.feature.print'), yes(v.features.print) + (v.features.print && v.printer.host ? ` (${v.printer.name || v.printer.host})` : '')),
        row(t('setup.cloudTitle'), v.backup.provider === 'none' ? t('setup.off') : v.backup.provider === 's3' ? 'S3' : 'Nextcloud'),
        row(t('setup.feature.mail'), yes(v.features.mail) + (v.features.mail && v.mail.host ? ` (${v.mail.host})` : ''))),
      h('p', { class: 'small muted' }, t('setup.finishText')),
    ];
  }

  function draw() {
    const id = STEPS[step];
    const body = { code: stepCode, basics: stepBasics, server: stepServer, access: stepAccess, features: stepFeatures, extras: stepExtras, finish: stepFinish }[id]();
    mount(root,
      h('header', { class: 'topbar' },
        h('div', { class: 'topbar-inner' }, h('span', { class: 'brand' }, logo(), t('app.name'))),
        h('div', { class: 'hero' },
          h('h1', null, t('setup.title')),
          h('p', null, t('setup.intro')))),
      h('main', { class: 'page' },
        h('ol', { class: 'setup-steps', 'aria-label': t('setup.progress') },
          STEPS.map((s, i) => h('li', { class: i === step ? 'on' : i < step ? 'done' : '', 'aria-current': i === step ? 'step' : null }, t(`setup.step.${s}`)))),
        h('form', { class: 'card setup-card', onsubmit: next, novalidate: true },
          body,
          err,
          h('div', { class: 'row', style: { justifyContent: 'space-between' } },
            step > 0 ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { err.textContent = ''; step -= 1; draw(); } }, t('setup.back')) : h('span'),
            h('button', { type: 'submit', class: 'btn btn-primary' }, id === 'finish' ? [icon('check', 18), t('setup.finish')] : t('setup.next'))))));
    const first = root.querySelector('form input, form select');
    if (first) first.focus();
  }

  draw();
  if (v.code) next().catch(() => {}); // code from the link in the log: skip the first step
}
