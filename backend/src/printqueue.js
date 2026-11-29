'use strict';
// Druckaufträge pro Abzug in der Datenbank. Damit geht nach einem Neustart kein Abzug verloren
// und keiner wird doppelt gedruckt: Vor jedem Senden steht in der Datenbank, was gleich gesendet wird.
//
// Zustände eines Abzugs:
//   wartet     noch nicht an den Drucker geschickt
//   sendet     wird gerade geschickt. Steht das nach einem Absturz noch da, ist unklar, ob der Drucker
//              den Auftrag bekommen hat. Dann wird der Drucker nach dem Namen der Sendung gefragt.
//   gesendet   der Drucker hat den Auftrag angenommen (Auftragsnummer in printer_job)
//   fertig, fehler, abgebrochen
const { db, now } = require('./db');

const rows = (jobId) => db.prepare('SELECT * FROM print_copies WHERE job_id = ? ORDER BY no').all(jobId);
const mark = (jobId, list, sql, ...args) => {
  const stmt = db.prepare(`UPDATE print_copies SET ${sql} WHERE job_id = ? AND no = ?`);
  for (const r of list) stmt.run(...args, jobId, r.no);
};

// Legt die Abzüge eines Auftrags an. Aufträge von vor dieser Version, die gerade beim Drucker liegen,
// gelten als eine Sendung mit allen Abzügen.
function ensureCopies(job) {
  const have = db.prepare('SELECT COUNT(*) AS c FROM print_copies WHERE job_id = ?').get(job.id).c;
  if (have >= job.copies) return;
  const legacy = have === 0 && job.status === 'druckt' && job.cups_job;
  const ins = db.prepare('INSERT OR IGNORE INTO print_copies (job_id,no,status,printer_job,sent_at) VALUES (?,?,?,?,?)');
  for (let no = have + 1; no <= job.copies; no++) ins.run(job.id, no, legacy ? 'gesendet' : 'wartet', legacy ? job.cups_job : null, legacy ? job.started_at || now() : null);
}

// Ein Schritt für einen Auftrag. drv kapselt den Drucker:
//   print(copies, name) -> { cupsJob, printer }   find(name) -> Auftragsnummer oder null (wirft, wenn der Drucker nicht antwortet)
//   state(cupsJob) -> 'aktiv' | 'fertig' | 'abgebrochen'   atOnce(n) -> so viele Abzüge in einer Sendung   count(n)   note(text)
// Ergebnis: { state: 'aktiv' | 'fertig' | 'fehler', started?, cupsJob?, printer?, since?, retry?, error? }
async function step(job, drv) {
  ensureCopies(job);
  const out = {};
  let rs = rows(job.id);

  // 1. Unklare Sendung klären (Absturz oder Netzfehler mitten im Senden)
  const unclear = rs.filter((r) => r.status === 'sendet');
  if (unclear.length) {
    let found;
    try { found = await drv.find(unclear[0].send_name); } catch (e) { return { state: 'aktiv', retry: e }; }
    if (found) {
      mark(job.id, unclear, "status = 'gesendet', printer_job = ?", found);
      Object.assign(out, { started: true, cupsJob: found });
      drv.note(`Sendung „${unclear[0].send_name}“ beim Drucker wiedergefunden, wird nicht noch einmal gedruckt`);
    } else {
      mark(job.id, unclear, "status = 'wartet', send_name = NULL, sent_at = NULL");
    }
    rs = rows(job.id);
  }

  // 2. Laufende Sendung prüfen
  const sent = rs.filter((r) => r.status === 'gesendet');
  if (sent.length) {
    const st = await drv.state(sent[0].printer_job);
    if (st === 'abgebrochen') {
      mark(job.id, sent, "status = 'fehler', done_at = ?", now());
      return { ...out, state: 'fehler', error: 'Der Drucker hat den Auftrag abgebrochen' };
    }
    if (st !== 'fertig') return { ...out, state: 'aktiv', since: sent[0].sent_at };
    mark(job.id, sent, "status = 'fertig', done_at = ?", now());
    drv.count(sent.length);
    rs = rows(job.id);
  }

  // 3. Nächste Sendung
  const open = rs.filter((r) => r.status === 'wartet');
  if (!open.length) return { ...out, state: 'fertig' };
  const batch = open.slice(0, Math.max(1, Math.min(open.length, drv.atOnce(open.length))));
  const name = `Fotobox ${job.id}-${batch[0].no}`;
  mark(job.id, batch, "status = 'sendet', send_name = ?, sent_at = ?", name, now());
  try {
    const r = await drv.print(batch.length, name);
    mark(job.id, batch, "status = 'gesendet', printer_job = ?", r.cupsJob);
    return { ...out, state: 'aktiv', started: true, cupsJob: r.cupsJob, printer: r.printer, since: now() };
  } catch (e) {
    // Vorübergehender Fehler: Die Abzüge bleiben auf „sendet“ und werden im nächsten Durchlauf geklärt.
    if (e.retry) return { ...out, state: 'aktiv', retry: e };
    mark(job.id, batch, "status = 'fehler', done_at = ?", now());
    return { ...out, state: 'fehler', error: e.message };
  }
}

// Auftrag abgebrochen oder gescheitert: alles, was noch offen ist, schließen
function close(jobId, status) {
  db.prepare("UPDATE print_copies SET status = ?, done_at = ? WHERE job_id = ? AND status IN ('wartet','sendet','gesendet')").run(status, now(), jobId);
}

const progress = (jobId) => {
  const rs = rows(jobId);
  return { total: rs.length, done: rs.filter((r) => r.status === 'fertig').length };
};

module.exports = { step, ensureCopies, close, rows, progress };
