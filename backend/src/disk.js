'use strict';
// Speicherplatz des Datenordners überwachen. Wird er knapp, bekommt der Admin eine Mail
// und in der Verwaltung erscheint ein Hinweis. Pro Stufe gibt es genau eine Mail, bis wieder Platz ist.

const fs = require('fs');
const cfg = require('./config');
const settings = require('./settings');
const { logEvent } = require('./db');

const LEVELS = ['ok', 'warnung', 'kritisch'];
const HYSTERESIS = 2; // Prozentpunkte, die wieder frei sein müssen, bevor eine Stufe als erledigt gilt

function usage(dir = cfg.dataDir) {
  try {
    const s = fs.statfsSync(dir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (!total) return null;
    return { total, free, freePct: Math.round((free / total) * 1000) / 10 };
  } catch {
    return null; // Dateisystem meldet nichts (z. B. unter Windows mit altem Node)
  }
}

// Schwellen aus den Einstellungen, immer sinnvoll sortiert (kritisch liegt unter der Warnung)
function thresholds(s = settings.getAll()) {
  const warn = Math.min(90, Math.max(0, Number(s.diskWarnFreePct) || 0));
  const crit = Math.min(warn, Math.max(0, Number(s.diskCritFreePct) || 0));
  return { warn, crit };
}

// Stufe 0 = genug Platz, 1 = Warnung, 2 = kritisch. "prev" sorgt dafür, dass die Stufe nicht an der Grenze flackert.
function levelFor(freePct, t, prev = 0) {
  const below = (limit, wasBelow) => limit > 0 && freePct < limit + (wasBelow ? HYSTERESIS : 0);
  if (below(t.crit, prev >= 2)) return 2;
  if (below(t.warn, prev >= 1)) return 1;
  return 0;
}

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1).replace('.', ',') + ' GB';

function status(u = usage()) {
  const t = thresholds();
  if (!u) return { known: false, level: 0, state: LEVELS[0], warnPct: t.warn, critPct: t.crit };
  const level = levelFor(u.freePct, t, Number(settings.get('diskLevel')) || 0);
  return { known: true, level, state: LEVELS[level], total: u.total, free: u.free, freePct: u.freePct, freeText: gb(u.free), totalText: gb(u.total), warnPct: t.warn, critPct: t.crit };
}

function mailText(st) {
  const kind = st.level === 2 ? 'fast voll' : 'wird knapp';
  return {
    subject: `Fotobox: Speicherplatz ${kind} (${st.freeText} frei)`,
    text: [
      `Der Speicher der Fotobox ${kind}.`,
      '',
      `Frei: ${st.freeText} von ${st.totalText} (${String(st.freePct).replace('.', ',')} %).`,
      `Warnung ab weniger als ${st.warnPct} % frei, kritisch ab weniger als ${st.critPct} %.`,
      '',
      'Was hilft: In der Verwaltung alte Partys als ZIP herunterladen und Fotos löschen, die Aufbewahrungsdauer unter „Einstellungen“ verkürzen oder der VM mehr Speicher geben.',
      'Ist der Speicher voll, können keine neuen Fotos mehr gespeichert werden.',
    ].join('\n'),
  };
}

// Regelmäßig aufgerufen. "send" verschickt die Mail (mailer.sendNotice), in Tests wird es ersetzt.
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
      try { mailed = await send(m.subject, m.text); } catch (e) { console.error('Speicherwarnung per Mail:', e.message); }
      // Ohne Mail bleibt die alte Stufe stehen: beim nächsten Durchlauf wird es erneut versucht.
      // Im Protokoll steht der Fehlversuch höchstens einmal pro Stunde.
      if (mailed || Date.now() - failLogged >= 3600_000) {
        logEvent({ actor: 'System', action: 'speicher', detail: `Speicherplatz ${st.level === 2 ? 'fast voll' : 'wird knapp'}: ${st.freeText} frei (${st.freePct} %)${mailed ? ', Mail verschickt' : ', Mail nicht verschickt'}` });
      }
      if (mailed) { settings.setInternal('diskLevel', st.level); failLogged = 0; } else if (Date.now() - failLogged >= 3600_000) failLogged = Date.now();
    } else if (st.level < prev) {
      settings.setInternal('diskLevel', st.level);
      logEvent({ actor: 'System', action: 'speicher', detail: `Wieder mehr Speicherplatz frei: ${st.freeText} (${st.freePct} %)` });
    }
    return st;
  } finally {
    busy = false;
  }
}

module.exports = { usage, thresholds, levelFor, status, check, mailText, LEVELS };
