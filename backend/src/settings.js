'use strict';
// Settings the admin can change in the web UI (stored in the database).

const { db } = require('./db');
const box = require('./secretbox');
const i18n = require('./i18n');

// The SMTP password is stored encrypted in the database
const MAIL = 'fotobox-smtp'; // old project name on purpose: it is the encryption context of the stored SMTP password

const DEFAULTS = {
  maxCopies: 2,              // at most this many prints per print job
  guestPrintLimit: 3,        // prints per guest phone
  guestMailLimit: 5,         // mails per guest phone
  partyPrintLimit: 150,      // prints per party in total (guests)
  partyMailLimit: 300,       // mails per party in total
  maxRecipients: 3,          // recipients per mail
  approveExternalPrints: false, // guest prints from outside the home network only after approval
  fixedCodeEnabled: false,   // fixed code that always leads to the active party (for a poster that stays up)
  fixedCode: '',             // created when switched on, only changeable via setInternal
  boxEnabled: true,          // box view for the tablet. Off = only the guest page on the phones
  features: { print: true, mail: true }, // switches for printing and sending photos by mail, see features.js
  overlay: true,             // legacy: banner on/off. Only applies while no default design is chosen
  designs: [],               // designs allowed for the print (empty = all), see designs.js
  defaultDesign: '',         // default design (empty = classic)
  bannerText: '{party}  ·  {date}', // text on the banner, {party} and {date} (or {datum}) are replaced
  bannerMode: 'party',       // default text: 'party' = template above (name + date), 'datum' = date only
  bannerChoice: true,        // guests may choose between both texts
  orientation: 'wahl',       // wahl = guests choose landscape or portrait, otherwise fixed 'quer' (landscape) or 'hoch' (portrait)
  defaultOrientation: 'quer',
  dateRollHour: 5,           // automatic party date: until this hour the previous day still counts
  diskWarnFreePct: 15,       // storage warning by mail when less than this percentage is free (0 = off)
  diskCritFreePct: 5,        // second, urgent warning
  diskWarnMail: '',          // recipient of the warning (empty = sender address of the Photobox)
  diskLevel: 0,              // last reported level (internal)
  setup: {},                 // first-use installer: { done, at }, see setup.js
  localAdmin: {},            // password hash of the local admin (home network only), see localadmin.js
  oidc: {},                  // sign-in, see oidcsettings.js (own validation, secret encrypted)
  backup: {},                // cloud backup: { enabled, provider } (backup.js). Empty = from before S3, see backupOf
  s3: {},                    // backup to S3, see s3.js (own validation, secret key encrypted)
  nextcloud: {},             // backup to Nextcloud, see nextcloud.js (own validation, password encrypted)
  language: i18n.envLanguage(), // language of mails, legal templates and test print (de/en). Starting value PHOTOBOX_LANG
  uiTheme: 'standard',       // look of the UI, see UI_THEMES
  uiAccent: '',              // custom accent color as #RRGGBB (empty = color of the chosen look)
  // Defaults per look: { <theme>: { design } }. The design of the active look wins over defaultDesign
  // (empty = defaultDesign). The logo of each look is in logo.js.
  themePresets: { fankurve: { design: 'fanschal' } },
  ipRetentionDays: 7,        // shorten IP addresses in the log after this many days (0 = never)
  logRetentionDays: 90,      // delete log, finished jobs and old guest devices after this many days (0 = never)
  printingPaused: false,
  activePrinter: '',         // empty = CUPS default printer
  printerHost: '',           // address of the active printer (printing via IPP, no driver)
  printers: [],              // all configured printers, see printers.js
  activePrinterId: '',
  // Extra options for "lp". Paper size and borderless are set on the printer queue.
  printOptions: ['-o', 'print-scaling=fill'],
  // Own counter for supplies (the printer doesn't report a fill level)
  setCapacity: 108,          // prints per set (e.g. RP-108)
  cassetteCapacity: 54,      // prints per ink cassette
  supplyWarnAt: 10,          // warn when this few prints are left
  setUsed: 0,
  cassetteUsed: 0,
  retentionDays: 30,         // delete photos this many days after upload (0 = never)
  wifi: { ssid: '', password: '', security: 'WPA' },
  // Imprint and privacy policy as plain text (lines starting with "# " are headings). Empty = template, see legal.js
  legal: { impressum: '', datenschutz: '' },
  mail: {
    from: '',
    subject: '', // empty = default subject in the guest's language (mailer.js)
    text: '',    // empty = default text in the guest's language (mailer.js)
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
  },
};

// Look of the web UI (box, guest page, admin). The colors themselves are in frontend/css/app.css.
const UI_THEMES = ['standard', 'terminal', 'nacht', 'hell', 'fankurve'];
// Keys with fixed allowed values: anything else is dropped when saving
const CHECKS = {
  dateRollHour: (v) => v <= 23,
  diskWarnFreePct: (v) => v <= 90,
  diskCritFreePct: (v) => v <= 90,
  diskWarnMail: (v) => v === '' || (v.length <= 120 && !/[\s<>,;]/.test(v) && v.indexOf('@') > 0 && v.indexOf('@') === v.lastIndexOf('@') && v.slice(v.indexOf('@') + 2).includes('.')),
  language: (v) => i18n.LANGUAGES.includes(v),
  uiTheme: (v) => UI_THEMES.includes(v),
  uiAccent: (v) => v === '' || /^#[0-9a-f]{6}$/i.test(v),
};

function getAll() {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try {
      const v = JSON.parse(row.value);
      if (out[row.key] && typeof out[row.key] === 'object' && !Array.isArray(out[row.key])) Object.assign(out[row.key], v);
      else out[row.key] = v;
    } catch { /* ignore a broken row */ }
  }
  if (box.isSealed(out.mail.pass)) out.mail.pass = box.open(out.mail.pass, MAIL);
  if (process.env.PHOTOBOX_SMTP_PASS) out.mail.pass = process.env.PHOTOBOX_SMTP_PASS;
  return out;
}

function get(key) {
  return getAll()[key];
}

// Keys with their own validation (printers.js). They can't be set via update().
const INTERNAL = new Set(['printers', 'activePrinterId', 'diskLevel', 'nextcloud', 'fixedCode', 'oidc', 'backup', 's3', 'setup', 'localAdmin']);
function setInternal(key, value) {
  if (!INTERNAL.has(key)) throw new Error('Not an internal key');
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

function storedMailPass() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
  try { return (row && JSON.parse(row.value).pass) || ''; } catch { return ''; }
}
// Existing installations: encrypt an SMTP password still stored in plain text, once
(function sealStoredMailPass() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
  if (!row) return;
  try {
    const m = JSON.parse(row.value);
    if (m && m.pass && !box.isSealed(m.pass)) {
      m.pass = box.seal(m.pass, MAIL);
      db.prepare("UPDATE settings SET value = ? WHERE key = 'mail'").run(JSON.stringify(m));
    }
  } catch { /* ignore a broken row */ }
})();

// Update from 2.1: an admin who already chose a default design keeps it, the built-in preset of the fan look
// (scarf) only applies to installations without an own choice
(function keepChosenDesign() {
  const has = (k) => !!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(k);
  if (has('themePresets') || !has('defaultDesign')) return;
  const presets = Object.fromEntries(Object.keys(DEFAULTS.themePresets).map((t) => [t, { design: '' }]));
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('themePresets', JSON.stringify(presets));
})();

// Only accept known keys with a matching type
function update(patch) {
  const cur = getAll();
  const stmt = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS) || INTERNAL.has(k)) continue;
    const def = DEFAULTS[k];
    let val = v;
    if (typeof def === 'number') {
      val = Number(v);
      if (!Number.isFinite(val) || val < 0) continue;
      val = Math.floor(val);
      if (CHECKS[k] && !CHECKS[k](val)) continue;
    } else if (typeof def === 'boolean') {
      val = !!v;
    } else if (typeof def === 'string') {
      val = String(v ?? '').slice(0, 200);
      if (CHECKS[k] && !CHECKS[k](val)) continue;
    } else if (k === 'themePresets') {
      val = cleanPresets(v, cur[k]);
      if (!val) continue;
    } else if (Array.isArray(def)) {
      if (!Array.isArray(v)) continue;
      val = v.map((x) => String(x).slice(0, 100)).slice(0, 20);
    } else if (typeof def === 'object') {
      if (!v || typeof v !== 'object') continue;
      val = { ...cur[k] };
      for (const [sk, sv] of Object.entries(v)) {
        if (!(sk in def)) continue;
        if (k === 'mail' && sk === 'pass' && (sv === '' || sv == null)) continue; // empty password field = unchanged
        if (k === 'mail' && sk === 'pass') { val[sk] = String(sv).slice(0, 2000); continue; }
        val[sk] = typeof def[sk] === 'number' ? Number(sv) || def[sk] : typeof def[sk] === 'boolean' ? !!sv : String(sv ?? '').slice(0, k === 'legal' ? 12000 : 2000);
      }
    }
    // getAll() returns the SMTP password in plain text (also one from the environment). It is only stored encrypted,
    // and a password from the environment not at all.
    if (k === 'mail') val.pass = process.env.PHOTOBOX_SMTP_PASS && !('pass' in v && v.pass) ? storedMailPass() : box.seal(val.pass, MAIL);
    stmt.run(k, JSON.stringify(val));
  }
  return getAll();
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789-';
// Theme presets: only known looks, a design is an id or empty (designs.resolve checks that it exists)
function cleanPresets(v, cur) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const t of UI_THEMES) {
    const p = Object.prototype.hasOwnProperty.call(v, t) ? v[t] : cur && cur[t];
    if (p === undefined) continue;
    const design = p && typeof p.design === 'string' && p.design.length <= 40 && [...p.design].every((c) => ID_CHARS.includes(c)) ? p.design : '';
    out[t] = { design };
  }
  return out;
}

// Look for the web UI, always with valid values (even if the database says otherwise)
function uiView(s = getAll()) {
  return {
    theme: CHECKS.uiTheme(s.uiTheme) ? s.uiTheme : 'standard',
    accent: typeof s.uiAccent === 'string' && CHECKS.uiAccent(s.uiAccent) ? s.uiAccent.toLowerCase() : '',
  };
}

// Cloud backup on/off and storage. Installations from before S3 only know nextcloud.enabled.
function backupOf(s) {
  const b = s.backup || {};
  if (b.provider) return { enabled: !!b.enabled, provider: b.provider };
  return { enabled: !!(s.nextcloud && s.nextcloud.enabled), provider: 'nextcloud' };
}

// For the web UI: never return passwords
function publicView() {
  const s = getAll();
  s.mail = { ...s.mail, pass: '', passSet: !!s.mail.pass };
  delete s.nextcloud; // has its own view without passwords (nextcloud.view)
  delete s.oidc; // likewise (oidcsettings.view)
  delete s.s3; // likewise (s3.view)
  delete s.localAdmin;
  delete s.setup;
  return s;
}

module.exports = { getAll, get, update, setInternal, publicView, uiView, backupOf, UI_THEMES, DEFAULTS };
