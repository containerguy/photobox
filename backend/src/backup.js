'use strict';
// Back up photos without banner (originals without metadata) to a cloud storage: Nextcloud or S3.
// One queue for all providers. Uploads run in the background; the party goes on without internet too.
// Each provider module registers itself with { id, label, ready(), target(), upload(t, photo, party), reset() }.

const settings = require('./settings');
const partydate = require('./partydate');
const features = require('./features');
const { db, now, logEvent } = require('./db');

const MAX_TRIES = 12;
// Goes up with every change of storage, so a batch still running for the old one does not count for the new one
let generation = 0;
const providers = {};
function register(p) { providers[p.id] = p; }

// { enabled, provider }. Installations from before S3 only have nextcloud.enabled.
function conf() { return settings.backupOf(settings.getAll()); }
function setConf(patch) {
  const cur = conf();
  const next = { ...cur };
  if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
  if (patch.provider !== undefined) {
    if (!providers[patch.provider]) throw new Error('Unknown storage');
    next.provider = patch.provider;
  }
  settings.setInternal('backup', next);
  // A different storage: what was uploaded before is not there. Start over; "upload existing photos" fills it.
  if (next.provider !== cur.provider) {
    generation += 1; // a running upload batch for the old storage stops and records nothing
    db.prepare('DELETE FROM cloud_uploads').run();
    lastProblem = '';
  }
  if (next.enabled) setImmediate(tick);
  return next;
}
const active = () => providers[conf().provider];

const safeName = (s) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// Target path of a photo: "<folder>/<date party>/file.jpg", or flat with date and party in the file name
function remotePath(c, photo, party) {
  const day = partydate.autoIso(photo.created_at, settings.get('dateRollHour'));
  const pname = safeName(party && party.name) || 'Photobox';
  const file = `photobox-${String(photo.no).padStart(4, '0')}-${photo.id.slice(0, 8)}.jpg`;
  if (c.mode === 'share') return { dir: '', file: `${day}_${pname.replace(/ /g, '-')}_${file}` };
  const dir = [c.folder, c.dayFolders !== false ? `${day} ${pname}` : ''].filter(Boolean).join('/');
  return { dir, file: c.dayFolders !== false ? file : `${day}_${file}` };
}

function enqueue(photoId) {
  if (!conf().enabled) return;
  db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) VALUES (?, 'wartet', 0, 0, ?)").run(photoId, now());
  setImmediate(tick);
}

// Queue all photos that were not uploaded yet (e.g. after setting up)
function backfill() {
  const r = db.prepare("INSERT OR IGNORE INTO cloud_uploads (photo_id,status,tries,next_try,created_at) SELECT id, 'wartet', 0, 0, ? FROM photos WHERE deleted = 0").run(now());
  setImmediate(tick);
  return r.changes;
}

// Retry failed uploads
function retry() {
  const r = db.prepare("UPDATE cloud_uploads SET status = 'wartet', tries = 0, next_try = 0 WHERE status IN ('fehler', 'wartet')").run();
  setImmediate(tick);
  return r.changes;
}

let busy = false;
let lastProblem = '';
async function tick() {
  if (busy) return;
  const c = conf();
  const p = providers[c.provider];
  if (!c.enabled || !p) return;
  busy = true;
  const gen = generation;
  try {
    const rows = db.prepare("SELECT * FROM cloud_uploads WHERE status = 'wartet' AND next_try <= ? ORDER BY created_at LIMIT 5").all(now());
    if (!rows.length) return;
    let t;
    try { t = p.target(); } catch (e) { noteProblem(p, e.message); return; }
    for (const row of rows) {
      if (gen !== generation) break;
      const photo = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(row.photo_id);
      if (!photo) { db.prepare('DELETE FROM cloud_uploads WHERE photo_id = ?').run(row.photo_id); continue; }
      const party = photo.party_id ? db.prepare('SELECT * FROM parties WHERE id = ?').get(photo.party_id) : null;
      try {
        const remote = await p.upload(t, photo, party);
        if (gen !== generation) break;
        db.prepare("UPDATE cloud_uploads SET status = 'fertig', done_at = ?, remote_path = ?, error = NULL WHERE photo_id = ?").run(now(), remote, row.photo_id);
        if (lastProblem) { logEvent({ actor: 'System', action: p.id, detail: `Uploading to the ${p.label} works again` }); lastProblem = ''; }
      } catch (e) {
        if (gen !== generation) break;
        const tries = row.tries + 1;
        const give = e.permanent || tries >= MAX_TRIES;
        db.prepare('UPDATE cloud_uploads SET tries = ?, next_try = ?, error = ?, status = ? WHERE photo_id = ?')
          .run(tries, now() + Math.min(60, 2 ** tries) * 60_000, String(e.message).slice(0, 300), give ? 'fehler' : 'wartet', row.photo_id);
        noteProblem(p, e.message);
        // After an error, do not try all further photos right away
        break;
      }
    }
  } catch (e) {
    console.error('Backup queue:', e.message);
  } finally {
    busy = false;
  }
  if (db.prepare("SELECT 1 FROM cloud_uploads WHERE status = 'wartet' AND next_try <= ? LIMIT 1").get(now())) setImmediate(tick);
}

// The same error is logged only once until uploads work again
function noteProblem(p, message) {
  const m = String(message).slice(0, 200);
  if (m === lastProblem) return;
  lastProblem = m;
  logEvent({ actor: 'System', action: p.id, detail: `Uploading to the ${p.label} fails: ${m}` });
}

function status() {
  const c = db.prepare("SELECT SUM(status='wartet') AS wartet, SUM(status='fertig') AS fertig, SUM(status='fehler') AS fehler, MAX(done_at) AS last FROM cloud_uploads").get();
  const err = db.prepare("SELECT error FROM cloud_uploads WHERE error IS NOT NULL AND status IN ('wartet','fehler') ORDER BY next_try DESC LIMIT 1").get();
  const total = db.prepare('SELECT COUNT(*) AS c FROM photos WHERE deleted = 0').get().c;
  const b = conf();
  return { enabled: !!b.enabled, provider: b.provider, waiting: c.wartet || 0, done: c.fertig || 0, failed: c.fehler || 0, lastDone: c.last || null, lastError: err ? err.error : '', photos: total };
}

features.register({
  id: 'cloud',
  on: () => !!conf().enabled,
  ready: () => { const p = active(); return !!(p && p.ready()); },
  provider: () => conf().provider,
  set: (v) => setConf({ enabled: v }),
});

const timer = setInterval(tick, 30_000);
timer.unref();

module.exports = { register, conf, setConf, enqueue, backfill, retry, tick, status, remotePath, safeName, providers };
