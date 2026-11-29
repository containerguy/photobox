'use strict';
// Drucken über CUPS: Warteschlange in der Datenbank, ein Auftrag nach dem anderen,
// echter Auftragsstatus über lpstat. Druckerverwaltung über lpadmin/lpinfo.

const { execFile } = require('child_process');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, logEvent } = require('./db');
const { filePath, testImage } = require('./images');

const run = (cmd, args, timeout = 20000) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(String(stdout));
    });
  });

const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

// ---------- Testmodus: simulierter Drucker ----------
const fake = { printers: [{ name: 'selphy', state: 'idle', enabled: true, uri: 'usb://Canon/SELPHY%20CP1500', isDefault: true }], jobs: new Map(), n: 0 };

// ---------- Druckerverwaltung ----------
async function listPrinters() {
  if (cfg.dryRun) return fake.printers.map((p) => ({ ...p }));
  let out = '';
  try { out = await run('lpstat', ['-l', '-p']); } catch (e) { if (!/No destinations/i.test(e.message)) throw e; }
  const printers = [];
  for (const line of out.split('\n')) {
    const m = /^printer (\S+) (?:is )?(idle|now printing|disabled)/.exec(line);
    if (m) printers.push({ name: m[1], state: m[2] === 'now printing' ? 'printing' : m[2], enabled: m[2] !== 'disabled', uri: '', isDefault: false });
  }
  try {
    const v = await run('lpstat', ['-v']);
    for (const line of v.split('\n')) {
      const m = /^device for (\S+): (.+)$/.exec(line);
      const p = m && printers.find((x) => x.name === m[1]);
      if (p) p.uri = m[2];
    }
  } catch { /* egal */ }
  try {
    const d = await run('lpstat', ['-d']);
    const m = /destination: (\S+)/.exec(d);
    const p = m && printers.find((x) => x.name === m[1]);
    if (p) p.isDefault = true;
  } catch { /* kein Standarddrucker */ }
  return printers;
}

async function discover() {
  if (cfg.dryRun) {
    return { devices: [{ uri: 'usb://Canon/SELPHY%20CP1300?serial=TEST', info: 'Canon SELPHY CP1300' }], drivers: [{ model: 'gutenprint.5.3://canon-cp1300/expert', name: 'Canon SELPHY CP1300 - CUPS+Gutenprint' }, { model: 'gutenprint.5.3://canon-cp1500/expert', name: 'Canon SELPHY CP1500 - CUPS+Gutenprint' }] };
  }
  const devices = [];
  try {
    const v = await run('lpinfo', ['-l', '-v'], 60000);
    let cur = null;
    for (const line of v.split('\n')) {
      const u = /^Device: uri = (.+)$/.exec(line.trim());
      if (u) { cur = { uri: u[1], info: '' }; if (!/^(file|serial|parallel|socket|ipp|ipps|http|https|lpd|smb|dnssd)$/.test(u[1])) devices.push(cur); continue; }
      const i = /^info = (.+)$/.exec(line.trim());
      if (i && cur) cur.info = i[1];
    }
  } catch (e) { throw new Error('Geräte konnten nicht gesucht werden: ' + e.message); }
  const drivers = [];
  try {
    const m = await run('lpinfo', ['-m'], 60000);
    for (const line of m.split('\n')) {
      if (!/selphy|canon-cp|everywhere/i.test(line)) continue;
      const i = line.indexOf(' ');
      if (i > 0) drivers.push({ model: line.slice(0, i), name: line.slice(i + 1) });
    }
  } catch { /* ohne Treiberliste weiter */ }
  return { devices: devices.filter((d) => d.uri.includes('://')), drivers };
}

async function addPrinter({ name, uri, model }) {
  if (!NAME_RE.test(name || '')) throw new Error('Name: nur Buchstaben, Ziffern, - und _');
  if (!/^[a-z]+:\/\/\S+$/i.test(uri || '')) throw new Error('Ungültige Geräteadresse');
  if (!/^[\w.:/@+-]+$/.test(model || '')) throw new Error('Ungültiger Treiber');
  if (cfg.dryRun) { fake.printers.push({ name, state: 'idle', enabled: true, uri, isDefault: false }); return; }
  await run('lpadmin', ['-p', name, '-E', '-v', uri, '-m', model], 60000);
}

async function removePrinter(name) {
  if (!NAME_RE.test(name)) throw new Error('Ungültiger Name');
  if (cfg.dryRun) { fake.printers = fake.printers.filter((p) => p.name !== name); return; }
  await run('lpadmin', ['-x', name]);
}

async function enablePrinter(name) {
  if (!NAME_RE.test(name)) throw new Error('Ungültiger Name');
  if (cfg.dryRun) { const p = fake.printers.find((x) => x.name === name); if (p) { p.enabled = true; p.state = 'idle'; } return; }
  await run('cupsenable', [name]).catch(() => run('/usr/sbin/cupsenable', [name]));
  await run('cupsaccept', [name]).catch(() => run('/usr/sbin/cupsaccept', [name])).catch(() => {});
}

// ---------- Druckauftrag an CUPS ----------
async function sendToCups(file, copies) {
  const s = settings.getAll();
  const args = [];
  if (s.activePrinter) args.push('-d', s.activePrinter);
  args.push('-n', String(copies), ...(s.printOptions || []), file);
  if (cfg.dryRun) {
    const id = `${s.activePrinter || 'selphy'}-${++fake.n}`;
    fake.jobs.set(id, now() + 3000 * copies);
    console.log('[Testmodus] lp', args.join(' '));
    return { cupsJob: id, printer: s.activePrinter || 'selphy' };
  }
  const out = await run('lp', args);
  const m = /request id is (\S+)/.exec(out);
  return { cupsJob: m ? m[1] : null, printer: s.activePrinter || '(Standard)' };
}

async function cupsJobDone(cupsJob) {
  if (!cupsJob) return true;
  if (cfg.dryRun) return (fake.jobs.get(cupsJob) || 0) <= now();
  const out = await run('lpstat', ['-W', 'not-completed', '-o']).catch(() => '');
  return !out.split('\n').some((l) => l.startsWith(cupsJob + ' '));
}

async function cancelCupsJob(cupsJob) {
  if (!cupsJob) return;
  if (cfg.dryRun) { fake.jobs.delete(cupsJob); return; }
  await run('cancel', [cupsJob]).catch(() => {});
}

// ---------- Warteschlange ----------
function enqueue({ photoId, deviceId, requestedBy, copies, needsApproval }) {
  const id = newId(8);
  db.prepare('INSERT INTO print_jobs (id,photo_id,device_id,requested_by,copies,status,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, photoId, deviceId || null, requestedBy, copies, needsApproval ? 'freigabe' : 'wartet', now());
  setImmediate(tick);
  return id;
}

// Anzahl Aufträge vor diesem (0 = wird gerade gedruckt)
function position(jobId) {
  const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);
  if (!job) return null;
  if (job.status === 'druckt') return 0;
  if (job.status !== 'wartet') return -1;
  return db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE (status = 'druckt') OR (status = 'wartet' AND created_at < ?)").get(job.created_at).c;
}

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    // laufenden Auftrag prüfen
    const cur = db.prepare("SELECT * FROM print_jobs WHERE status = 'druckt' ORDER BY started_at LIMIT 1").get();
    if (cur) {
      const done = await cupsJobDone(cur.cups_job);
      if (done) {
        db.prepare("UPDATE print_jobs SET status = 'fertig', finished_at = ? WHERE id = ?").run(now(), cur.id);
        logEvent({ actor: 'System', action: 'druck_fertig', photoId: cur.photo_id, deviceId: cur.device_id, detail: `${cur.copies}× gedruckt` });
      } else if (now() - cur.started_at > 10 * 60_000) {
        db.prepare("UPDATE print_jobs SET status = 'fehler', error = ?, finished_at = ? WHERE id = ?").run('Zeitüberschreitung (Papier/Farbe prüfen)', now(), cur.id);
      }
      return;
    }
    if (settings.get('printingPaused')) return;
    const next = db.prepare("SELECT * FROM print_jobs WHERE status = 'wartet' ORDER BY created_at LIMIT 1").get();
    if (!next) return;
    try {
      const file = next.photo_id === 'test' ? await testImage(new Date().toLocaleString('de-DE')) : filePath(next.photo_id, 'print');
      const r = await sendToCups(file, next.copies);
      db.prepare("UPDATE print_jobs SET status = 'druckt', started_at = ?, cups_job = ?, printer = ? WHERE id = ?").run(now(), r.cupsJob, r.printer, next.id);
    } catch (e) {
      db.prepare("UPDATE print_jobs SET status = 'fehler', error = ?, finished_at = ? WHERE id = ?").run(e.message.slice(0, 300), now(), next.id);
      logEvent({ actor: 'System', action: 'druck_fehler', photoId: next.photo_id, deviceId: next.device_id, detail: e.message.slice(0, 200) });
    }
  } catch (e) {
    console.error('Druckwarteschlange:', e.message);
  } finally {
    busy = false;
  }
}
setInterval(tick, 3000).unref();

async function cancelJob(jobId) {
  const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);
  if (!job || ['fertig', 'fehler', 'abgebrochen'].includes(job.status)) return false;
  if (job.status === 'druckt') await cancelCupsJob(job.cups_job);
  db.prepare("UPDATE print_jobs SET status = 'abgebrochen', finished_at = ? WHERE id = ?").run(now(), jobId);
  setImmediate(tick);
  return true;
}

function approveJob(jobId) {
  const r = db.prepare("UPDATE print_jobs SET status = 'wartet' WHERE id = ? AND status = 'freigabe'").run(jobId);
  setImmediate(tick);
  return r.changes > 0;
}

module.exports = { listPrinters, discover, addPrinter, removePrinter, enablePrinter, enqueue, position, cancelJob, approveJob, tick };
