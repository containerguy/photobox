'use strict';
// Watch the free space of the data folder. When it runs low, the admin gets a mail
// and the admin UI shows a notice. There is exactly one mail per level until space is freed again.
// The level names are stored values and stay as they are.

const fs = require('fs');
const cfg = require('./config');
const settings = require('./settings');
const { logEvent } = require('./db');
const { serverLanguage } = require('./i18n');

const LEVELS = ['ok', 'warnung', 'kritisch'];
const HYSTERESIS = 2; // percentage points that must be free again before a level counts as resolved

function usage(dir = cfg.dataDir) {
  try {
    const s = fs.statfsSync(dir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (!total) return null;
    return { total, free, freePct: Math.round((free / total) * 1000) / 10 };
  } catch {
    return null; // the file system reports nothing (e.g. on Windows with an old Node)
  }
}

// Thresholds from the settings, always in a sensible order (critical is below the warning)
function thresholds(s = settings.getAll()) {
  const warn = Math.min(90, Math.max(0, Number(s.diskWarnFreePct) || 0));
  const crit = Math.min(warn, Math.max(0, Number(s.diskCritFreePct) || 0));
  return { warn, crit };
}

// Level 0 = enough space, 1 = warning, 2 = critical. "prev" keeps the level from flickering at the limit.
function levelFor(freePct, t, prev = 0) {
  const below = (limit, wasBelow) => limit > 0 && freePct < limit + (wasBelow ? HYSTERESIS : 0);
  if (below(t.crit, prev >= 2)) return 2;
  if (below(t.warn, prev >= 1)) return 1;
  return 0;
}

const num = (n, lang = serverLanguage()) => (lang === 'de' ? String(n).replace('.', ',') : String(n));
const gb = (bytes) => num((bytes / 1024 ** 3).toFixed(1)) + ' GB';

function status(u = usage()) {
  const t = thresholds();
  if (!u) return { known: false, level: 0, state: LEVELS[0], warnPct: t.warn, critPct: t.crit };
  const level = levelFor(u.freePct, t, Number(settings.get('diskLevel')) || 0);
  return { known: true, level, state: LEVELS[level], total: u.total, free: u.free, freePct: u.freePct, freeText: gb(u.free), totalText: gb(u.total), warnPct: t.warn, critPct: t.crit };
}

// Warning mail in the server language (PHOTOBOX_LANG)
function mailText(st, lang = serverLanguage()) {
  if (lang === 'de') {
    const kind = st.level === 2 ? 'fast voll' : 'wird knapp';
    return {
      subject: `Fotobox: Speicherplatz ${kind} (${st.freeText} frei)`,
      text: [
        `Der Speicher der Fotobox ${kind}.`,
        '',
        `Frei: ${st.freeText} von ${st.totalText} (${num(st.freePct, lang)} %).`,
        `Warnung ab weniger als ${st.warnPct} % frei, kritisch ab weniger als ${st.critPct} %.`,
        '',
        'Was hilft: In der Verwaltung alte Partys als ZIP herunterladen und Fotos löschen, die Aufbewahrungsdauer unter „Einstellungen“ verkürzen oder der VM mehr Speicher geben.',
        'Ist der Speicher voll, können keine neuen Fotos mehr gespeichert werden.',
      ].join('\n'),
    };
  }
  const kind = st.level === 2 ? 'almost full' : 'running low';
  return {
    subject: `Photobox: disk space ${kind} (${st.freeText} free)`,
    text: [
      `The storage of the Photobox is ${kind}.`,
      '',
      `Free: ${st.freeText} of ${st.totalText} (${num(st.freePct, lang)} %).`,
      `Warning below ${st.warnPct} % free, critical below ${st.critPct} %.`,
      '',
      'What helps: download old parties as ZIP in the admin UI and delete their photos, shorten the retention period under "Settings" or give the VM more storage.',
      'Once the storage is full, no new photos can be saved.',
    ].join('\n'),
  };
}

// Called regularly. "send" sends the mail (mailer.sendNotice); tests replace it.
let busy = false;
let failLogged = 0;
async function check(send, read = usage) {
  if (busy) return null;
  busy = true;
  try {
    const st = status(read());
    if (!st.known) return st;
    const prev = Number(settings.get('diskLevel')) || 0;
    if (st.level > prev) {
      const m = mailText(st);
      let mailed = false;
      try { mailed = await send(m.subject, m.text); } catch (e) { console.error('Disk warning mail:', e.message); }
      // Without a mail the old level stays: the next run tries again.
      // The log shows the failed attempt at most once per hour.
      if (mailed || Date.now() - failLogged >= 3600_000) {
        logEvent({ actor: 'System', action: 'speicher', detail: `Disk space ${st.level === 2 ? 'almost full' : 'running low'}: ${st.freeText} free (${st.freePct} %)${mailed ? ', mail sent' : ', mail not sent'}` });
      }
      if (mailed) { settings.setInternal('diskLevel', st.level); failLogged = 0; } else if (Date.now() - failLogged >= 3600_000) failLogged = Date.now();
    } else if (st.level < prev) {
      settings.setInternal('diskLevel', st.level);
      logEvent({ actor: 'System', action: 'speicher', detail: `More disk space free again: ${st.freeText} (${st.freePct} %)` });
    }
    return st;
  } finally {
    busy = false;
  }
}

module.exports = { usage, thresholds, levelFor, status, check, mailText, LEVELS };
