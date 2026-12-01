'use strict';
// Date of a party. If the party has no fixed date, today's date applies automatically.
// Special case: until the day change early in the morning (default 5 a.m.) the previous day still counts,
// so a party keeps its date past midnight.

const settings = require('./settings');
const cfg = require('./config');

const DEFAULT_TZ = 'Europe/Berlin';
function zone() {
  const tz = cfg.timezone || DEFAULT_TZ;
  try { new Intl.DateTimeFormat('de-DE', { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}

const pad = (n) => String(n).padStart(2, '0');

// Calendar day of the party at time "at" as DD.MM.YYYY.
// Calculated with the local time (not "minus 5 hours"), so it is also right when the clocks change.
function autoDate(at = Date.now(), rollHour = 5, tz = zone()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(at))) parts[p.type] = Number(p.value);
  const roll = Number.isFinite(Number(rollHour)) ? Math.min(23, Math.max(0, Math.floor(Number(rollHour)))) : 5;
  // The calendar day is calculated further in UTC: there is no daylight saving time there
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - (parts.hour < roll ? 1 : 0)));
  return `${pad(day.getUTCDate())}.${pad(day.getUTCMonth() + 1)}.${day.getUTCFullYear()}`;
}

// The same day as YYYY-MM-DD, for folder and file names
function autoIso(at = Date.now(), rollHour = 5, tz = zone()) {
  const [d, m, y] = autoDate(at, rollHour, tz).split('.');
  return `${y}-${m}-${d}`;
}

const isAuto = (party) => !String((party && party.date_label) || '').trim();

function dateLabel(party, at = Date.now()) {
  if (!party) return '';
  return isAuto(party) ? autoDate(at, settings.get('dateRollHour')) : String(party.date_label).trim();
}

// Party with the date filled in, for banner and mail. "at" = time the photo was taken.
function withDate(party, at = Date.now()) {
  return party ? { ...party, date_label: dateLabel(party, at) } : null;
}

module.exports = { autoDate, autoIso, dateLabel, withDate, isAuto, zone };
