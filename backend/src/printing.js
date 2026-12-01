'use strict';
// Printing: queue in the database, one job after another.
// Default is IPP straight to the printer (ipp.js); alternatively via CUPS with lpstat/lpadmin/lpinfo.
// A SELPHY in the Wi-Fi is addressed without a driver via IPP (CUPS queue "selphy").
// Errors such as "out of paper" are queried directly from the printer (ipp.js).
// Job states are stored values and stay in German: wartet (waiting), freigabe (needs approval), druckt (printing),
// fertig (done), fehler (failed), abgebrochen (cancelled).

const { execFile } = require('child_process');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, logEvent } = require('./db');
const { printFile, testImage } = require('./images');
const ipp = require('./ipp');
const printers = require('./printers');
const { serverLanguage } = require('./i18n');

const run = (cmd, args, timeout = 20000) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(String(stdout));
    });
  });

const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const QUEUE = 'selphy';
// 'ipp': JPEG straight to the printer (no CUPS needed, default). 'cups': via a CUPS queue, e.g. for USB.
const MODE = cfg.printMode === 'cups' ? 'cups' : 'ipp';

// ---------- Dry run: simulated printer ----------
const fake = { printers: [{ name: 'selphy', state: 'idle', enabled: true, uri: 'ipp://192.168.1.50/ipp/print', isDefault: true }], jobs: new Map(), n: 0 };

// ---------- Printer management ----------
async function listPrinters() {
  if (MODE === 'ipp') {
    const act = printers.activeId();
    return printers.list().map((p) => ({ name: p.name, state: p.id === act && printerStatus.state === 'printing' ? 'printing' : 'idle', enabled: true, uri: p.uri, isDefault: p.id === act }));
  }
  if (cfg.dryRun) return fake.printers.map((p) => ({ ...p }));
  let out = '';
  try { out = await run('lpstat', ['-l', '-p']); } catch (e) { if (!/No destinations/i.test(e.message)) throw e; }
  const cups = [];
  for (const line of out.split('\n')) {
    const m = /^printer (\S+) (?:is )?(idle|now printing|disabled)/.exec(line);
    if (m) cups.push({ name: m[1], state: m[2] === 'now printing' ? 'printing' : m[2], enabled: m[2] !== 'disabled', uri: '', isDefault: false });
  }
  try {
    const v = await run('lpstat', ['-v']);
    for (const line of v.split('\n')) {
      const m = /^device for (\S+): (.+)$/.exec(line);
      const p = m && cups.find((x) => x.name === m[1]);
      if (p) p.uri = m[2];
    }
  } catch { /* ignore */ }
  try {
    const d = await run('lpstat', ['-d']);
    const m = /destination: (\S+)/.exec(d);
    const p = m && cups.find((x) => x.name === m[1]);
    if (p) p.isDefault = true;
  } catch { /* no default printer */ }
  return cups;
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
  } catch (e) { throw new Error('Could not search for devices: ' + e.message); }
  const drivers = [];
  try {
    const m = await run('lpinfo', ['-m'], 60000);
    for (const line of m.split('\n')) {
      if (!/selphy|canon-cp|everywhere/i.test(line)) continue;
      const i = line.indexOf(' ');
      if (i > 0) drivers.push({ model: line.slice(0, i), name: line.slice(i + 1) });
    }
  } catch { /* go on without a driver list */ }
  return { devices: devices.filter((d) => d.uri.includes('://')), drivers };
}

async function addPrinter({ name, uri, model }) {
  if (!NAME_RE.test(name || '')) throw new Error('Name: only letters, digits, - and _');
  if (!/^[a-z]+:\/\/\S+$/i.test(uri || '')) throw new Error('Invalid device address');
  if (!/^[\w.:/@+-]+$/.test(model || '')) throw new Error('Invalid driver');
  if (cfg.dryRun) { fake.printers.push({ name, state: 'idle', enabled: true, uri, isDefault: false }); return; }
  await run('lpadmin', ['-p', name, '-E', '-v', uri, '-m', model], 60000);
}

async function removePrinter(name) {
  if (!NAME_RE.test(name)) throw new Error('Invalid name');
  if (cfg.dryRun) { fake.printers = fake.printers.filter((p) => p.name !== name); return; }
  await run('lpadmin', ['-x', name]);
}

async function enablePrinter(name) {
  if (!NAME_RE.test(name)) throw new Error('Invalid name');
  if (cfg.dryRun) { const p = fake.printers.find((x) => x.name === name); if (p) { p.enabled = true; p.state = 'idle'; } return; }
  await run('cupsenable', [name]).catch(() => run('/usr/sbin/cupsenable', [name]));
  await run('cupsaccept', [name]).catch(() => run('/usr/sbin/cupsaccept', [name])).catch(() => {});
}

// ---------- SELPHY in the Wi-Fi: queue via IPP (without a driver) ----------
// Looks for the 100 x 148 mm postcard among the paper sizes of the queue, preferably borderless.
function pickPageSize(lpoptionsOutput) {
  const line = lpoptionsOutput.split('\n').find((l) => /^PageSize\//.test(l));
  if (!line) return null;
  const choices = line.slice(line.indexOf(':') + 1).trim().split(/\s+/).map((c) => c.replace(/^\*/, ''));
  const size = choices.filter((c) => /100x148|hagaki|postcard|4x6/i.test(c));
  const rank = (c) => (/100x148|hagaki|postcard/i.test(c) ? 0 : 2) + (/borderless|fullbleed/i.test(c) ? 0 : 1);
  size.sort((a, b) => rank(a) - rank(b));
  return size[0] || null;
}

let queueInfo = { ok: false, pageSize: null, maxCopies: 1, error: null, checkedAt: 0, mediaList: [], scaling: null };
const FAKE_CAPS = { jpeg: true, media: 'jpn_hagaki_100x148mm', mediaList: ['jpn_hagaki_100x148mm', 'na_index-4x6_4x6in', 'iso_a4_210x297mm'], mediaDefault: 'jpn_hagaki_100x148mm', scaling: ['auto', 'fit', 'fill'], maxCopies: 99, model: 'Test printer' };

// Paper size and scaling: what is set for the printer, otherwise what the printer offers for the postcard
function jobOptions(caps) {
  const p = printers.active() || {};
  const list = caps.mediaList || [];
  // A configured size the printer does not know would make every job fail
  const wanted = p.media && (!list.length || list.includes(p.media)) ? p.media : null;
  return {
    pageSize: wanted || caps.media || null,
    mediaUnknown: !!p.media && !wanted,
    scaling: p.scaling && (caps.scaling || []).includes(p.scaling) ? p.scaling : null,
    mediaList: caps.mediaList || [],
  };
}

// Queries the capabilities. If the printer demands encryption (HTTP 426), switch to ipps://.
async function probe(uri) {
  try { return { uri, caps: await ipp.getCapabilities(uri) }; } catch (e) {
    if (e.httpStatus !== 426 || ipp.isTls(uri)) throw e;
    const secure = ipp.toTls(uri);
    return { uri: secure, caps: await ipp.getCapabilities(secure) };
  }
}
const probeError = (uri, e) => (e.code === 'TLS_PIN' ? e.message : `The printer at ${uri} does not answer. Is it switched on and in the Wi-Fi? (${e.message.slice(0, 100)})`);

// Asks a printer whether it is reachable and accepts JPEG. Returns the address it really answers at.
async function checkPrinter(uri) {
  if (cfg.dryRun) return { uri, caps: FAKE_CAPS };
  if (MODE !== 'ipp') return { uri, caps: null };
  let r;
  try { r = await probe(uri); } catch (e) { throw new Error(probeError(uri, e)); }
  if (!r.caps.jpeg) throw new Error('The printer does not accept JPEG images via IPP. Set up printing via CUPS instead (PHOTOBOX_PRINT_MODE=cups, see README).');
  return r;
}

async function setupIppPrinter(input) {
  let uri = ipp.normalizeUri(input);
  if (!uri) throw new Error('Please enter the IP address of the printer, for example 192.168.1.50');
  const fail = (msg, detail) => {
    queueInfo = { ok: false, pageSize: null, maxCopies: 1, error: String(detail || msg).slice(0, 200), checkedAt: now(), mediaList: [], scaling: null };
    throw new Error(msg);
  };
  if (cfg.dryRun) {
    const p = fake.printers.find((x) => x.name === QUEUE);
    if (p) p.uri = uri; else fake.printers.push({ name: QUEUE, state: 'idle', enabled: true, uri, isDefault: true });
    queueInfo = { ok: true, maxCopies: 99, error: null, checkedAt: now(), ...jobOptions(FAKE_CAPS) };
  } else if (MODE === 'ipp') {
    let caps;
    try {
      const r = await probe(uri);
      caps = r.caps;
      // First encrypted contact: keep the address and the certificate with the printer
      const act = printers.active();
      if (act && act.uri === uri && (r.uri !== uri || (caps.tlsFingerprint && !act.tlsFingerprint))) {
        printers.setTls(act.id, r.uri, caps.tlsFingerprint || act.tlsFingerprint);
        if (caps.tlsFingerprint) logEvent({ actor: 'System', action: 'drucker', detail: `Remembered certificate of ${act.name} (${caps.tlsFingerprint.slice(0, 23)}…)` });
      }
      uri = r.uri;
    } catch (e) {
      fail(probeError(uri, e), e.message);
    }
    if (!caps.jpeg) fail('The printer does not accept JPEG images via IPP. Set up printing via CUPS instead (PHOTOBOX_PRINT_MODE=cups, see README).');
    queueInfo = { ok: true, maxCopies: caps.maxCopies || 1, error: null, checkedAt: now(), ...jobOptions(caps) };
  } else {
    try {
      await run('lpadmin', ['-p', QUEUE, '-E', '-v', uri, '-m', 'everywhere'], 90000);
    } catch (e) {
      fail(`The printer at ${uri} is not reachable or does not answer via IPP. Is it switched on and in the Wi-Fi? (${e.message.slice(0, 120)})`, e.message);
    }
    let pageSize = null;
    try {
      pageSize = pickPageSize(await run('lpoptions', ['-p', QUEUE, '-l']));
      if (pageSize) await run('lpadmin', ['-p', QUEUE, '-o', `PageSize=${pageSize}`]);
      else await run('lpadmin', ['-p', QUEUE, '-o', 'media=jpn_hagaki_100x148mm']);
      await run('lpadmin', ['-d', QUEUE]).catch(() => {});
    } catch (e) { console.error('Setting the paper size:', e.message); }
    queueInfo = { ok: true, pageSize, maxCopies: 99, error: null, checkedAt: now(), mediaList: [], scaling: null };
  }
  settings.update({ printerHost: uri, activePrinter: QUEUE });
  setImmediate(pollPrinter);
  return queueInfo;
}

// After a change to the active printer: query capabilities and state again
function invalidate() {
  queueInfo = { ok: false, pageSize: null, maxCopies: 1, error: null, checkedAt: 0, mediaList: [], scaling: null };
  printerStatus = { configured: !!settings.get('printerHost'), reachable: false, state: 'unknown', problems: [], reasons: [], message: '', model: '', checkedAt: 0 };
}

// Makes a configured printer the Photobox printer. Not while printing.
async function switchTo(id) {
  if (db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE status = 'druckt'").get().c) throw new Error('Printing right now. Please wait until the job is done.');
  const p = printers.setActive(id);
  invalidate();
  await ensureQueue().catch(() => {});
  await pollPrinter().catch(() => {});
  return p;
}

// Checks regularly whether the printer is there. In CUPS mode the queue is recreated after a restart.
let ensuring = null;
function ensureQueue() {
  if (!ensuring) ensuring = ensureQueueOnce().finally(() => { ensuring = null; });
  return ensuring;
}
async function ensureQueueOnce() {
  const host = settings.get('printerHost');
  if (!host) return;
  if (queueInfo.ok && now() - queueInfo.checkedAt < 5 * 60_000) return;
  if (!queueInfo.ok && now() - queueInfo.checkedAt < 20_000) return;
  try {
    if (MODE === 'cups' && !cfg.dryRun) {
      const q = (await listPrinters()).find((p) => p.name === QUEUE);
      if (q && q.uri === ipp.normalizeUri(host)) { queueInfo = { ...queueInfo, ok: true, error: null, checkedAt: now() }; return; }
    }
    await setupIppPrinter(host);
    console.log(`Printer ${host} ready (paper: ${queueInfo.pageSize || 'printer default'})`);
  } catch (e) { /* queueInfo holds the error, next attempt in 20 seconds */ }
}
// Is printing waiting for a printer that is unreachable right now?
const waitingForPrinter = () => !cfg.dryRun && !!settings.get('printerHost') && !queueInfo.ok;

// ---------- Printer state via IPP ----------
let printerStatus = { configured: false, reachable: false, state: 'unknown', problems: [], reasons: [], message: '', model: '', checkedAt: 0 };
let fakeProblem = null; // dry run only: PHOTOBOX_FAKE_PROBLEM=papier

async function pollPrinter() {
  const host = settings.get('printerHost');
  if (!host) { printerStatus = { configured: false, reachable: false, state: 'unknown', problems: [], reasons: [], message: '', model: '', checkedAt: now() }; return; }
  if (cfg.dryRun) {
    fakeProblem = process.env.PHOTOBOX_FAKE_PROBLEM || null;
    const attrs = { 'printer-state': [fakeProblem ? 5 : 3], 'printer-state-reasons': [fakeProblem === 'papier' ? 'media-empty-error' : fakeProblem === 'farbband' ? 'marker-supply-empty-error' : 'none'], 'printer-make-and-model': ['Canon SELPHY CP1500 (dry run)'] };
    printerStatus = { configured: true, reachable: true, host, ...ipp.interpret(attrs), checkedAt: now() };
    return;
  }
  const before = printerStatus.problems.map((p) => p.code).join(',');
  try {
    printerStatus = { configured: true, reachable: true, host, ...ipp.interpret(await ipp.getPrinterAttributes(host)), checkedAt: now() };
    if (!queueInfo.ok) ensureQueue().catch(() => {});
  } catch (e) {
    printerStatus = { configured: true, reachable: false, host, state: 'unknown', reasons: [], message: '', model: printerStatus.model || '',
      problems: [e.code === 'TLS_PIN' ? { code: 'zertifikat', text: e.message } : { code: 'offline', text: 'The printer is not reachable. Is it switched on and in the Wi-Fi?' }], checkedAt: now() };
    if (MODE === 'ipp') queueInfo = { ...queueInfo, ok: false, error: 'not reachable', checkedAt: now() - 15_000 };
  }
  const after = printerStatus.problems.map((p) => p.code).join(',');
  if (after && after !== before) logEvent({ actor: 'System', action: 'drucker', detail: `Printer reports: ${printerStatus.problems.map((p) => p.text).join(' ')}`.slice(0, 200) });
  if (!after && before) logEvent({ actor: 'System', action: 'drucker', detail: 'Printer is ready again' });
}
setInterval(() => { pollPrinter().catch(() => {}); }, 10_000).unref();

const status = () => ({ ...printerStatus, mode: MODE, tls: ipp.isTls(settings.get('printerHost') || ''), queue: { ok: queueInfo.ok, pageSize: queueInfo.pageSize, error: queueInfo.error, mediaUnknown: !!queueInfo.mediaUnknown, mediaList: queueInfo.mediaList || [], scaling: queueInfo.scaling || null } });
const problemText = () => (printerStatus.problems[0] ? printerStatus.problems[0].text : null);

// ---------- Counters for paper and ink (per printer) ----------
// Without a configured IPP printer (CUPS mode, e.g. USB) the single counter from the settings still applies.
const legacy = () => { const s = settings.getAll(); return { setCapacity: s.setCapacity, cassetteCapacity: s.cassetteCapacity, setUsed: s.setUsed, cassetteUsed: s.cassetteUsed }; };
const supplies = () => printers.supplies(printers.active() || legacy());
function countPrints(n) {
  const id = printers.activeId();
  if (id) return printers.count(id, n);
  const s = settings.getAll();
  settings.update({ setUsed: s.setUsed + n, cassetteUsed: s.cassetteUsed + n });
}
function adjustSupplies(delta, id) {
  const target = id || printers.activeId();
  if (target) return printers.adjust(target, delta);
  const s = settings.getAll();
  const clamp = (v, cap) => Math.min(cap, Math.max(0, v));
  settings.update({ setUsed: clamp(s.setUsed + delta, s.setCapacity), cassetteUsed: clamp(s.cassetteUsed + delta, s.cassetteCapacity) });
  return supplies();
}
function resetSupplies(what, id) {
  const target = id || printers.activeId();
  if (target) return printers.reset(target, what);
  settings.update(what === 'set' ? { setUsed: 0, cassetteUsed: 0 } : { cassetteUsed: 0 });
  return supplies();
}

// ---------- Sending a print job ----------
const fs = require('fs');
const printqueue = require('./printqueue');

// Sends one submission (one or more copies) to the printer. The name makes it findable at the printer again.
async function sendToPrinter(file, copies, name) {
  const s = settings.getAll();
  if (cfg.dryRun) {
    const id = `${s.activePrinter || QUEUE}-${++fake.n}`;
    fake.jobs.set(id, now() + 3000 * copies);
    console.log(`[dry run] Print ${copies}× ${file}`);
    return { cupsJob: id, printer: (printers.active() || {}).name || s.activePrinter || QUEUE };
  }
  if (MODE === 'ipp') {
    if (!s.printerHost) throw new Error('No printer has been set up yet');
    const id = await ipp.printJob(s.printerHost, fs.readFileSync(file), { copies, media: queueInfo.pageSize, scaling: queueInfo.scaling, name });
    return { cupsJob: `ipp:${id}`, printer: (printers.active() || {}).name || QUEUE };
  }
  const args = [];
  if (s.activePrinter) args.push('-d', s.activePrinter);
  // Pass only harmless options to lp (no file paths, no further switches)
  const extra = (s.printOptions || []).filter((o) => o === '-o' || /^[A-Za-z0-9][\w.:=,+-]*$/.test(o));
  args.push('-n', String(copies), ...extra, '--', file);
  const out = await run('lp', args);
  const m = /request id is (\S+)/.exec(out);
  return { cupsJob: m ? m[1] : null, printer: s.activePrinter || '(default)' };
}

// Looks up a submission at the printer by its name. Only possible via IPP, otherwise it counts as not arrived.
async function findSent(name) {
  if (cfg.dryRun || MODE !== 'ipp' || !name) return null;
  const host = settings.get('printerHost');
  if (!host) return null;
  const id = await ipp.findJob(host, name);
  return id == null ? null : `ipp:${id}`;
}

// Returns 'fertig' (done), 'aktiv' (active) or 'abgebrochen' (cancelled)
async function printerJobState(cupsJob) {
  if (!cupsJob) return 'fertig';
  if (cfg.dryRun) return (fake.jobs.get(cupsJob) || 0) <= now() ? 'fertig' : 'aktiv';
  if (cupsJob.startsWith('ipp:')) {
    try {
      const st = await ipp.jobState(settings.get('printerHost'), parseInt(cupsJob.slice(4), 10));
      return st === 'unbekannt' ? 'fertig' : st; // the printer forgets finished jobs
    } catch { return 'aktiv'; } // printer not reachable right now: ask again later
  }
  const out = await run('lpstat', ['-W', 'not-completed', '-o']).catch(() => '');
  return out.split('\n').some((l) => l.startsWith(cupsJob + ' ')) ? 'aktiv' : 'fertig';
}

async function cancelCupsJob(cupsJob) {
  if (!cupsJob) return;
  if (cfg.dryRun) { fake.jobs.delete(cupsJob); return; }
  if (cupsJob.startsWith('ipp:')) { await ipp.cancelJob(settings.get('printerHost'), parseInt(cupsJob.slice(4), 10)).catch(() => {}); return; }
  await run('cancel', [cupsJob]).catch(() => {});
}

// ---------- Queue ----------
function enqueue({ photoId, deviceId, requestedBy, copies, needsApproval }) {
  const id = newId(8);
  db.prepare('INSERT INTO print_jobs (id,photo_id,device_id,requested_by,copies,status,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, photoId, deviceId || null, requestedBy, copies, needsApproval ? 'freigabe' : 'wartet', now());
  setImmediate(tick);
  return id;
}

// Number of jobs ahead of this one (0 = printing right now)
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
    // First continue the running job, otherwise start the next waiting one
    let job = db.prepare("SELECT * FROM print_jobs WHERE status = 'druckt' ORDER BY started_at LIMIT 1").get();
    if (!job) {
      if (settings.get('printingPaused')) return;
      await ensureQueue();
      if (waitingForPrinter()) return; // jobs wait until the printer is back
      job = db.prepare("SELECT * FROM print_jobs WHERE status = 'wartet' ORDER BY created_at LIMIT 1").get();
      if (!job) return;
    }
    const fail = (text) => {
      printqueue.close(job.id, 'fehler');
      db.prepare("UPDATE print_jobs SET status = 'fehler', error = ?, finished_at = ? WHERE id = ?").run(text.slice(0, 300), now(), job.id);
      logEvent({ actor: 'System', action: 'druck_fehler', photoId: job.photo_id, deviceId: job.device_id, detail: text.slice(0, 200) });
    };
    let r;
    try {
      r = await printqueue.step(job, {
        print: async (copies, name) => sendToPrinter(job.photo_id === 'test' ? await testImage(new Date().toLocaleString(serverLanguage() === 'de' ? 'de-DE' : 'en-GB')) : printFile(job.photo_id), copies, name),
        find: findSent,
        state: printerJobState,
        atOnce: (n) => (cfg.dryRun || MODE !== 'ipp' || queueInfo.maxCopies >= n ? n : 1),
        count: countPrints,
        note: (text) => logEvent({ actor: 'System', action: 'drucker', photoId: job.photo_id, deviceId: job.device_id, detail: text.slice(0, 200) }),
      });
    } catch (e) { fail(e.message); return; }
    if (r.started) {
      // The printer has (at least) one submission: from now on the job counts as "druckt" (printing)
      db.prepare("UPDATE print_jobs SET status = 'druckt', started_at = COALESCE(started_at, ?), cups_job = ?, printer = COALESCE(?, printer) WHERE id = ?").run(now(), r.cupsJob, r.printer || null, job.id);
    }
    if (r.state === 'fertig') {
      db.prepare("UPDATE print_jobs SET status = 'fertig', finished_at = ? WHERE id = ?").run(now(), job.id);
      logEvent({ actor: 'System', action: 'druck_fertig', photoId: job.photo_id, deviceId: job.device_id, detail: `${job.copies}× printed` });
      setImmediate(tick);
    } else if (r.state === 'fehler') {
      fail(r.error);
    } else if (r.retry) {
      // Printer briefly unreachable or busy: the job waits and is continued
      queueInfo = { ...queueInfo, ok: false, error: r.retry.message.slice(0, 200), checkedAt: now() - 10_000 };
    } else if (r.since && now() - r.since > 10 * 60_000 && !printerStatus.problems.length) {
      // If the printer reports a problem (out of paper etc.), the job waits until it is fixed.
      fail('Timeout (check paper/ink)');
    }
  } catch (e) {
    console.error('Print queue:', e.message);
  } finally {
    busy = false;
  }
}
setInterval(tick, 3000).unref();

async function cancelJob(jobId) {
  const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);
  if (!job || ['fertig', 'fehler', 'abgebrochen'].includes(job.status)) return false;
  // Cancel at the printer what is already there. Also for a job that still counts as waiting after a network error.
  const sent = printqueue.rows(jobId).filter((r) => r.status === 'gesendet').map((r) => r.printer_job);
  for (const c of new Set(job.status === 'druckt' ? [job.cups_job, ...sent] : sent)) await cancelCupsJob(c);
  printqueue.close(jobId, 'abgebrochen');
  db.prepare("UPDATE print_jobs SET status = 'abgebrochen', finished_at = ? WHERE id = ?").run(now(), jobId);
  setImmediate(tick);
  return true;
}

function approveJob(jobId) {
  const r = db.prepare("UPDATE print_jobs SET status = 'wartet' WHERE id = ? AND status = 'freigabe'").run(jobId);
  setImmediate(tick);
  return r.changes > 0;
}

module.exports = { listPrinters, discover, addPrinter, removePrinter, enablePrinter, enqueue, position, cancelJob, approveJob, tick,
  setupIppPrinter, ensureQueue, pollPrinter, status, problemText, supplies, adjustSupplies, resetSupplies, pickPageSize, checkPrinter, switchTo, invalidate, QUEUE, MODE };
