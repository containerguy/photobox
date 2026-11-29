'use strict';
// IP-Adressen stehen nur im internen Protokoll (Admin). Nach Ablauf der Frist werden sie gekürzt,
// damit sich ein Missbrauch noch eingrenzen, aber kein einzelner Anschluss mehr benennen lässt.

const { db, now } = require('./db');

function shorten(ip) {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(String(ip));
  return m ? `${m[1]}.x` : 'gekürzt';
}

const JOBS = [
  { find: db.prepare("SELECT id AS k, ip FROM events WHERE at < ? AND ip IS NOT NULL AND ip NOT LIKE '%.x' AND ip <> 'gekürzt'"), set: db.prepare('UPDATE events SET ip = ? WHERE id = ?') },
  { find: db.prepare("SELECT id AS k, ip FROM photos WHERE created_at < ? AND ip IS NOT NULL AND ip NOT LIKE '%.x' AND ip <> 'gekürzt'"), set: db.prepare('UPDATE photos SET ip = ? WHERE id = ?') },
  { find: db.prepare("SELECT id AS k, last_ip AS ip FROM devices WHERE last_seen < ? AND last_ip IS NOT NULL AND last_ip NOT LIKE '%.x' AND last_ip <> 'gekürzt'"), set: db.prepare('UPDATE devices SET last_ip = ? WHERE id = ?') },
];

// days = 0 heißt: nie kürzen
function shortenIps(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return 0;
  const cutoff = now() - d * 86400_000;
  let n = 0;
  for (const j of JOBS) for (const r of j.find.all(cutoff)) { j.set.run(shorten(r.ip), r.k); n++; }
  return n;
}

module.exports = { shortenIps, shorten };
