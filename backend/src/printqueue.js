'use strict';
// Print jobs per copy in the database. This way no copy is lost after a restart
// and none is printed twice: before each send the database records what is about to be sent.
//
// States of a copy (stored values, kept in German):
//   wartet     waiting, not yet sent to the printer
//   sendet     being sent. If this is still there after a crash, it is unclear whether the printer
//              received the job. Then the printer is asked for the name of the submission.
//   gesendet   sent: the printer accepted the job (job number in printer_job)
//   fertig, fehler, abgebrochen   done, failed, cancelled
const { db, now } = require('./db');

const rows = (jobId) => db.prepare('SELECT * FROM print_copies WHERE job_id = ? ORDER BY no').all(jobId);
const mark = (jobId, list, sql, ...args) => {
  const stmt = db.prepare(`UPDATE print_copies SET ${sql} WHERE job_id = ? AND no = ?`);
  for (const r of list) stmt.run(...args, jobId, r.no);
};

// Creates the copies of a job. Jobs from before this version that are at the printer right now
// count as one submission with all copies.
function ensureCopies(job) {
  const have = db.prepare('SELECT COUNT(*) AS c FROM print_copies WHERE job_id = ?').get(job.id).c;
  if (have >= job.copies) return;
  const legacy = have === 0 && job.status === 'druckt' && job.cups_job;
  const ins = db.prepare('INSERT OR IGNORE INTO print_copies (job_id,no,status,printer_job,sent_at) VALUES (?,?,?,?,?)');
  for (let no = have + 1; no <= job.copies; no++) ins.run(job.id, no, legacy ? 'gesendet' : 'wartet', legacy ? job.cups_job : null, legacy ? job.started_at || now() : null);
}

// One step for a job. drv wraps the printer:
//   print(copies, name) -> { cupsJob, printer }   find(name) -> job number or null (throws when the printer does not answer)
//   state(cupsJob) -> 'aktiv' | 'fertig' | 'abgebrochen'   atOnce(n) -> that many copies in one submission   count(n)   note(text)
// Result: { state: 'aktiv' | 'fertig' | 'fehler', started?, cupsJob?, printer?, since?, retry?, error? }
async function step(job, drv) {
  ensureCopies(job);
  const out = {};
  let rs = rows(job.id);

  // 1. Resolve an unclear submission (crash or network error in the middle of sending)
  const unclear = rs.filter((r) => r.status === 'sendet');
  if (unclear.length) {
    let found;
    try { found = await drv.find(unclear[0].send_name); } catch (e) { return { state: 'aktiv', retry: e }; }
    if (found) {
      mark(job.id, unclear, "status = 'gesendet', printer_job = ?", found);
      Object.assign(out, { started: true, cupsJob: found });
      drv.note(`Found submission "${unclear[0].send_name}" at the printer again, it will not be printed twice`);
    } else {
      mark(job.id, unclear, "status = 'wartet', send_name = NULL, sent_at = NULL");
    }
    rs = rows(job.id);
  }

  // 2. Check the running submission
  const sent = rs.filter((r) => r.status === 'gesendet');
  if (sent.length) {
    const st = await drv.state(sent[0].printer_job);
    if (st === 'abgebrochen') {
      mark(job.id, sent, "status = 'fehler', done_at = ?", now());
      return { ...out, state: 'fehler', error: 'The printer cancelled the job' };
    }
    if (st !== 'fertig') return { ...out, state: 'aktiv', since: sent[0].sent_at };
    mark(job.id, sent, "status = 'fertig', done_at = ?", now());
    drv.count(sent.length);
    rs = rows(job.id);
  }

  // 3. Next submission
  const open = rs.filter((r) => r.status === 'wartet');
  if (!open.length) return { ...out, state: 'fertig' };
  const batch = open.slice(0, Math.max(1, Math.min(open.length, drv.atOnce(open.length))));
  const name = `Photobox ${job.id}-${batch[0].no}`;
  mark(job.id, batch, "status = 'sendet', send_name = ?, sent_at = ?", name, now());
  try {
    const r = await drv.print(batch.length, name);
    mark(job.id, batch, "status = 'gesendet', printer_job = ?", r.cupsJob);
    return { ...out, state: 'aktiv', started: true, cupsJob: r.cupsJob, printer: r.printer, since: now() };
  } catch (e) {
    // Temporary error: the copies stay on "sendet" and are resolved in the next run.
    if (e.retry) return { ...out, state: 'aktiv', retry: e };
    mark(job.id, batch, "status = 'fehler', done_at = ?", now());
    return { ...out, state: 'fehler', error: e.message };
  }
}

// Job cancelled or failed: close everything that is still open
function close(jobId, status) {
  db.prepare("UPDATE print_copies SET status = ?, done_at = ? WHERE job_id = ? AND status IN ('wartet','sendet','gesendet')").run(status, now(), jobId);
}

const progress = (jobId) => {
  const rs = rows(jobId);
  return { total: rs.length, done: rs.filter((r) => r.status === 'fertig').length };
};

module.exports = { step, ensureCopies, close, rows, progress };
