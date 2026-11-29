'use strict';
// Datum einer Party. Steht bei der Party kein festes Datum, gilt automatisch das aktuelle Datum.
// Besonderheit: Bis zum Tageswechsel am frühen Morgen (Standard 5 Uhr) zählt noch der Vortag,
// damit eine Feier über Mitternacht hinweg ihr Datum behält.

const settings = require('./settings');

const DEFAULT_TZ = 'Europe/Berlin';
function zone() {
  const tz = process.env.FOTOBOX_TZ || DEFAULT_TZ;
  try { new Intl.DateTimeFormat('de-DE', { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}

const pad = (n) => String(n).padStart(2, '0');

// Kalendertag der Feier zum Zeitpunkt "at" als TT.MM.JJJJ.
// Gerechnet wird mit der Uhrzeit vor Ort (nicht mit "minus 5 Stunden"), damit es auch bei der Zeitumstellung stimmt.
function autoDate(at = Date.now(), rollHour = 5, tz = zone()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(at))) parts[p.type] = Number(p.value);
  const roll = Number.isFinite(Number(rollHour)) ? Math.min(23, Math.max(0, Math.floor(Number(rollHour)))) : 5;
  // Der Kalendertag wird in UTC weitergerechnet: dort gibt es keine Zeitumstellung
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - (parts.hour < roll ? 1 : 0)));
  return `${pad(day.getUTCDate())}.${pad(day.getUTCMonth() + 1)}.${day.getUTCFullYear()}`;
}

// Derselbe Tag als JJJJ-MM-TT, für Ordner- und Dateinamen
function autoIso(at = Date.now(), rollHour = 5, tz = zone()) {
  const [d, m, y] = autoDate(at, rollHour, tz).split('.');
  return `${y}-${m}-${d}`;
}

const isAuto = (party) => !String((party && party.date_label) || '').trim();

function dateLabel(party, at = Date.now()) {
  if (!party) return '';
  return isAuto(party) ? autoDate(at, settings.get('dateRollHour')) : String(party.date_label).trim();
}

// Party mit ausgefülltem Datum, für Banner und Mail. "at" = Zeitpunkt der Aufnahme.
function withDate(party, at = Date.now()) {
  return party ? { ...party, date_label: dateLabel(party, at) } : null;
}

module.exports = { autoDate, autoIso, dateLabel, withDate, isAuto, zone };
