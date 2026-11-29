'use strict';
// Einstellungen, die der Admin in der Web-UI ändern kann (liegen in der Datenbank).

const { db } = require('./db');
const box = require('./secretbox');

// Das SMTP-Passwort liegt verschlüsselt in der Datenbank
const MAIL = 'fotobox-smtp';

const DEFAULTS = {
  maxCopies: 2,              // höchstens so viele Abzüge pro Druckauftrag
  guestPrintLimit: 3,        // Abzüge pro Gäste-Handy
  guestMailLimit: 5,         // Mails pro Gäste-Handy
  partyPrintLimit: 150,      // Abzüge pro Party gesamt (Gäste)
  partyMailLimit: 300,       // Mails pro Party gesamt
  maxRecipients: 3,          // Empfänger pro Mail
  approveExternalPrints: false, // Gäste-Drucke von außerhalb des Heimnetzes erst nach Freigabe
  fixedCodeEnabled: false,   // Fester Code, der immer zur aktiven Party führt (für einen Aushang, der hängen bleibt)
  fixedCode: '',             // wird beim Einschalten erzeugt, nur über setInternal änderbar
  boxEnabled: true,          // Box-Ansicht fürs Tablet. Aus = nur noch die Gästeseite auf den Handys
  overlay: true,             // alt: Leiste an/aus. Wirkt nur noch, solange kein Standard-Design gewählt ist
  designs: [],               // erlaubte Designs für den Abzug (leer = alle), siehe designs.js
  defaultDesign: '',         // voreingestelltes Design (leer = Klassisch)
  bannerText: '{party}  ·  {datum}', // Text auf dem Banner, {party} und {datum} werden ersetzt
  bannerMode: 'party',       // voreingestellter Text: 'party' = Vorlage oben (Name + Datum), 'datum' = nur das Datum
  bannerChoice: true,        // Gäste dürfen zwischen beiden Texten wählen
  orientation: 'wahl',       // wahl = Gäste wählen Quer- oder Hochformat, sonst fest 'quer' oder 'hoch'
  defaultOrientation: 'quer',
  dateRollHour: 5,           // automatisches Party-Datum: bis zu dieser Uhrzeit zählt noch der Vortag
  diskWarnFreePct: 15,       // Speicherwarnung per Mail, wenn weniger als so viel Prozent frei sind (0 = aus)
  diskCritFreePct: 5,        // zweite, dringende Warnung
  diskWarnMail: '',          // Empfänger der Warnung (leer = Absenderadresse der Fotobox)
  diskLevel: 0,              // zuletzt gemeldete Stufe (intern)
  nextcloud: {},             // Sicherung in die Nextcloud, siehe nextcloud.js (eigene Prüfung, Passwort verschlüsselt)
  uiTheme: 'standard',       // Aussehen der Oberfläche, siehe UI_THEMES
  uiAccent: '',              // eigene Akzentfarbe als #RRGGBB (leer = Farbe des gewählten Aussehens)
  ipRetentionDays: 7,        // IP-Adressen im Protokoll nach so vielen Tagen kürzen (0 = nie)
  logRetentionDays: 90,      // Protokoll, erledigte Aufträge und alte Gäste-Geräte nach so vielen Tagen löschen (0 = nie)
  printingPaused: false,
  activePrinter: '',         // leer = CUPS-Standarddrucker
  printerHost: '',           // Adresse des aktiven Druckers (Druck über IPP, ohne Treiber)
  printers: [],              // alle angelegten Drucker, siehe printers.js
  activePrinterId: '',
  // Zusätzliche Optionen für "lp". Papiergröße und randlos sind an der Druckerwarteschlange hinterlegt.
  printOptions: ['-o', 'print-scaling=fill'],
  // Eigener Zähler für das Verbrauchsmaterial (der Drucker meldet keinen Füllstand)
  setCapacity: 108,          // Abzüge pro Set (z. B. RP-108)
  cassetteCapacity: 54,      // Abzüge pro Farbkassette
  supplyWarnAt: 10,          // ab so wenigen verbleibenden Abzügen warnen
  setUsed: 0,
  cassetteUsed: 0,
  retentionDays: 30,         // Fotos so viele Tage nach dem Upload löschen (0 = nie)
  wifi: { ssid: '', password: '', security: 'WPA' },
  // Impressum und Datenschutzerklärung als einfacher Text (Zeilen mit „# “ sind Überschriften). Leer = Vorlage, siehe legal.js
  legal: { impressum: '', datenschutz: '' },
  mail: {
    from: '',
    subject: 'Dein Foto von der Party',
    text: 'Hallo!\n\nHier ist dein Foto aus der Fotobox.\n\nViel Spaß damit!',
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
  },
};

// Aussehen der Web-Oberfläche (Box, Gästeseite, Verwaltung). Die Farben selbst stehen in frontend/css/app.css.
const UI_THEMES = ['standard', 'terminal', 'nacht', 'hell'];
// Schlüssel mit festen erlaubten Werten: alles andere wird beim Speichern verworfen
const CHECKS = {
  dateRollHour: (v) => v <= 23,
  diskWarnFreePct: (v) => v <= 90,
  diskCritFreePct: (v) => v <= 90,
  diskWarnMail: (v) => v === '' || (v.length <= 120 && !/[\s<>,;]/.test(v) && v.indexOf('@') > 0 && v.indexOf('@') === v.lastIndexOf('@') && v.slice(v.indexOf('@') + 2).includes('.')),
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
    } catch { /* kaputte Zeile ignorieren */ }
  }
  if (box.isSealed(out.mail.pass)) out.mail.pass = box.open(out.mail.pass, MAIL);
  if (process.env.FOTOBOX_SMTP_PASS) out.mail.pass = process.env.FOTOBOX_SMTP_PASS;
  return out;
}

function get(key) {
  return getAll()[key];
}

// Schlüssel mit eigener Prüfung (printers.js). Sie lassen sich nicht über update() setzen.
const INTERNAL = new Set(['printers', 'activePrinterId', 'diskLevel', 'nextcloud', 'fixedCode']);
function setInternal(key, value) {
  if (!INTERNAL.has(key)) throw new Error('Kein interner Schlüssel');
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

function storedMailPass() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
  try { return (row && JSON.parse(row.value).pass) || ''; } catch { return ''; }
}
// Bestehende Installationen: ein noch im Klartext gespeichertes SMTP-Passwort einmalig verschlüsseln
(function sealStoredMailPass() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
  if (!row) return;
  try {
    const m = JSON.parse(row.value);
    if (m && m.pass && !box.isSealed(m.pass)) {
      m.pass = box.seal(m.pass, MAIL);
      db.prepare("UPDATE settings SET value = ? WHERE key = 'mail'").run(JSON.stringify(m));
    }
  } catch { /* kaputte Zeile ignorieren */ }
})();

// Nur bekannte Schlüssel mit passendem Typ übernehmen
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
    } else if (Array.isArray(def)) {
      if (!Array.isArray(v)) continue;
      val = v.map((x) => String(x).slice(0, 100)).slice(0, 20);
    } else if (typeof def === 'object') {
      if (!v || typeof v !== 'object') continue;
      val = { ...cur[k] };
      for (const [sk, sv] of Object.entries(v)) {
        if (!(sk in def)) continue;
        if (k === 'mail' && sk === 'pass' && (sv === '' || sv == null)) continue; // leeres Passwortfeld = unverändert
        if (k === 'mail' && sk === 'pass') { val[sk] = String(sv).slice(0, 2000); continue; }
        val[sk] = typeof def[sk] === 'number' ? Number(sv) || def[sk] : typeof def[sk] === 'boolean' ? !!sv : String(sv ?? '').slice(0, k === 'legal' ? 12000 : 2000);
      }
    }
    // getAll() liefert das SMTP-Passwort im Klartext (auch eines aus der Umgebung). Gespeichert wird nur verschlüsselt,
    // und ein Passwort aus der Umgebung gar nicht.
    if (k === 'mail') val.pass = process.env.FOTOBOX_SMTP_PASS && !('pass' in v && v.pass) ? storedMailPass() : box.seal(val.pass, MAIL);
    stmt.run(k, JSON.stringify(val));
  }
  return getAll();
}

// Aussehen für die Web-UI, immer mit gültigen Werten (auch wenn in der Datenbank etwas anderes steht)
function uiView(s = getAll()) {
  return {
    theme: CHECKS.uiTheme(s.uiTheme) ? s.uiTheme : 'standard',
    accent: typeof s.uiAccent === 'string' && CHECKS.uiAccent(s.uiAccent) ? s.uiAccent.toLowerCase() : '',
  };
}

// Für die Web-UI: Passwörter nie zurückgeben
function publicView() {
  const s = getAll();
  s.mail = { ...s.mail, pass: '', passSet: !!s.mail.pass };
  delete s.nextcloud; // hat eine eigene Ansicht ohne Passwörter (nextcloud.view)
  return s;
}

module.exports = { getAll, get, update, setInternal, publicView, uiView, UI_THEMES, DEFAULTS };
