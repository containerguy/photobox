'use strict';
// IP addresses appear only in the internal log (admin). After the retention period they are shortened,
// so abuse can still be narrowed down but no single connection can be named any more.
// Older installs stored the marker 'gekürzt'; it counts as shortened too.

const { db, now } = require('./db');

function shorten(ip) {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(String(ip));
  return m ? `${m[1]}.x` : 'shortened';
}

const JOBS = [
  { find: db.prepare("SELECT id AS k, ip FROM events WHERE at < ? AND ip IS NOT NULL AND ip NOT LIKE '%.x' AND ip NOT IN ('gekürzt', 'shortened')"), set: db.prepare('UPDATE events SET ip = ? WHERE id = ?') },
  { find: db.prepare("SELECT id AS k, ip FROM photos WHERE created_at < ? AND ip IS NOT NULL AND ip NOT LIKE '%.x' AND ip NOT IN ('gekürzt', 'shortened')"), set: db.prepare('UPDATE photos SET ip = ? WHERE id = ?') },
  { find: db.prepare("SELECT id AS k, last_ip AS ip FROM devices WHERE last_seen < ? AND last_ip IS NOT NULL AND last_ip NOT LIKE '%.x' AND last_ip NOT IN ('gekürzt', 'shortened')"), set: db.prepare('UPDATE devices SET last_ip = ? WHERE id = ?') },
];

// days = 0 means: never shorten
function shortenIps(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return 0;
  const cutoff = now() - d * 86400_000;
  let n = 0;
  for (const j of JOBS) for (const r of j.find.all(cutoff)) { j.set.run(shorten(r.ip), r.k); n++; }
  return n;
}

// Delete old entries from the log and the queues: events, finished print and mail jobs,
// used pairing codes and guest devices that have not been seen for that long.
// Photos have their own period (retentionDays). days = 0 means: never delete.
function purgeOld(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return 0;
  const cutoff = now() - d * 86400_000;
  let n = 0;
  db.transaction(() => {
    n += db.prepare('DELETE FROM events WHERE at < ?').run(cutoff).changes;
    n += db.prepare("DELETE FROM mails WHERE created_at < ? AND status <> 'wartet'").run(cutoff).changes;
    db.prepare("DELETE FROM print_copies WHERE job_id IN (SELECT id FROM print_jobs WHERE created_at < ? AND status IN ('fertig','fehler','abgebrochen'))").run(cutoff);
    n += db.prepare("DELETE FROM print_jobs WHERE created_at < ? AND status IN ('fertig','fehler','abgebrochen')").run(cutoff).changes;
    db.prepare('DELETE FROM pairing_codes WHERE expires_at < ?').run(cutoff);
    n += db.prepare("DELETE FROM devices WHERE kind = 'gast' AND last_seen < ?").run(cutoff).changes;
  })();
  return n;
}

module.exports = { shortenIps, shorten, purgeOld };
