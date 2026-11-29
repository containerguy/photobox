'use strict';
// Druckwarteschlange pro Abzug: übersteht Neustarts ohne fehlende und ohne doppelte Abzüge.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-queue-'));
const { db, now, newId } = require('../src/db');
const ipp = require('../src/ipp');
const printqueue = require('../src/printqueue');
const { createFakePrinter } = require('../src/tools/fake-printer');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jpeg = sharp({ create: { width: 600, height: 400, channels: 3, background: '#48a' } }).jpeg().toBuffer();

async function withPrinter(opts, fn) {
  const p = createFakePrinter({ printMs: 40, ...opts });
  await new Promise((r) => p.server.listen(0, '127.0.0.1', r));
  try { return await fn(`ipp://127.0.0.1:${p.server.address().port}/ipp/print`, p.state); } finally { p.server.close(); }
}
function newJob(copies, status = 'wartet') {
  const id = newId(8);
  db.prepare('INSERT INTO print_jobs (id,photo_id,requested_by,copies,status,created_at) VALUES (?,?,?,?,?,?)').run(id, 'foto', 'Test', copies, status, now());
  return () => db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id);
}
// Treiber wie in printing.js, aber direkt gegen den nachgebauten Drucker
function driver(uri, { atOnce = 1, counted = [], notes = [], failSend = null } = {}) {
  return {
    counted, notes,
    print: async (copies, name) => {
      if (failSend) throw failSend();
      return { cupsJob: `ipp:${await ipp.printJob(uri, await jpeg, { copies, name })}`, printer: 'Test' };
    },
    find: async (name) => { const id = await ipp.findJob(uri, name); return id == null ? null : `ipp:${id}`; },
    state: async (c) => { const st = await ipp.jobState(uri, parseInt(c.slice(4), 10)); return st === 'unbekannt' ? 'fertig' : st; },
    atOnce: (n) => Math.min(n, atOnce),
    count: (n) => counted.push(n),
    note: (t) => notes.push(t),
  };
}
// Schritte, bis der Auftrag fertig ist oder scheitert. Jeder Schritt bekommt einen neuen Treiber, wie nach einem Neustart.
async function runToEnd(job, make, max = 60) {
  for (let i = 0; i < max; i++) {
    const r = await printqueue.step(job(), make());
    if (r.started) db.prepare("UPDATE print_jobs SET status = 'druckt', cups_job = ? WHERE id = ?").run(r.cupsJob, job().id);
    if (r.state !== 'aktiv') return r;
    await sleep(25);
  }
  throw new Error('Auftrag wurde nicht fertig');
}
const statuses = (job) => printqueue.rows(job().id).map((r) => r.status);

test('Drucker druckt einzeln: drei Abzüge, drei Sendungen, jede mit eigenem Namen', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(3);
  const counted = [];
  const r = await runToEnd(job, () => driver(uri, { counted }));
  assert.strictEqual(r.state, 'fertig');
  assert.deepStrictEqual(state.received.map((x) => x.copies), [1, 1, 1]);
  assert.deepStrictEqual([...state.jobs.values()].map((j) => j.name), [1, 2, 3].map((n) => `Fotobox ${job().id}-${n}`));
  assert.deepStrictEqual(statuses(job), ['fertig', 'fertig', 'fertig']);
  assert.deepStrictEqual(counted, [1, 1, 1]);
}));

test('Drucker kann mehrere Abzüge: eine Sendung für alle', () => withPrinter({}, async (uri, state) => {
  const job = newJob(3);
  const counted = [];
  assert.strictEqual((await runToEnd(job, () => driver(uri, { atOnce: 99, counted }))).state, 'fertig');
  assert.deepStrictEqual(state.received.map((x) => x.copies), [3]);
  assert.deepStrictEqual(counted, [3]);
}));

test('Neustart mitten im Auftrag: der Rest wird gedruckt, nichts doppelt', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(3);
  // Erster Abzug geht raus, dann „stürzt der Dienst ab“: Es bleibt nur, was in der Datenbank steht.
  const first = await printqueue.step(job(), driver(uri));
  assert.strictEqual(first.started, true);
  db.prepare("UPDATE print_jobs SET status = 'druckt', cups_job = ? WHERE id = ?").run(first.cupsJob, job().id);
  assert.deepStrictEqual(statuses(job), ['gesendet', 'wartet', 'wartet']);
  await sleep(80);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 3, 'genau drei Drucke beim Drucker');
  assert.deepStrictEqual(statuses(job), ['fertig', 'fertig', 'fertig']);
}));

test('Absturz während des Sendens, Drucker hat den Auftrag bekommen: wird wiedergefunden und nicht noch einmal gedruckt', () => withPrinter({ maxCopies: 1, printMs: 60 }, async (uri, state) => {
  const job = newJob(2);
  printqueue.ensureCopies(job());
  // Zustand wie nach einem Absturz: In der Datenbank steht „sendet“, der Drucker hat die Sendung aber schon.
  const name = `Fotobox ${job().id}-1`;
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ?, sent_at = ? WHERE job_id = ? AND no = 1").run(name, now(), job().id);
  const atPrinter = await ipp.printJob(uri, await jpeg, { copies: 1, name });
  const d = driver(uri);
  const r = await printqueue.step(job(), d);
  assert.strictEqual(r.started, true);
  assert.strictEqual(r.cupsJob, `ipp:${atPrinter}`);
  assert.match(d.notes[0], /wiedergefunden/);
  assert.strictEqual(state.received.length, 1, 'kein zweiter Druck');
  db.prepare("UPDATE print_jobs SET status = 'druckt' WHERE id = ?").run(job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 2, 'insgesamt genau zwei Drucke');
}));

test('Wiederfinden klappt auch, wenn der Drucker inzwischen fertig ist', () => withPrinter({ maxCopies: 1, printMs: 10 }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  const name = `Fotobox ${job().id}-1`;
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(name, job().id);
  await ipp.printJob(uri, await jpeg, { copies: 1, name });
  await sleep(40);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('Absturz während des Sendens, Drucker hat nichts bekommen: wird neu gesendet', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(`Fotobox ${job().id}-1`, job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('Drucker nicht erreichbar bei unklarer Sendung: es wird gewartet, nicht blind neu gedruckt', async () => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = 'Fotobox x-1' WHERE job_id = ?").run(job().id);
  const r = await printqueue.step(job(), driver('ipp://127.0.0.1:9/ipp/print'));
  assert.strictEqual(r.state, 'aktiv');
  assert.ok(r.retry);
  assert.deepStrictEqual(statuses(job), ['sendet']);
});

test('Netzfehler beim Senden lässt den Abzug auf „sendet“, endgültige Ablehnung beendet den Auftrag', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(1);
  const netz = () => Object.assign(new Error('Verbindung weg'), { retry: true });
  const r = await printqueue.step(job(), driver(uri, { failSend: netz }));
  assert.strictEqual(r.state, 'aktiv');
  assert.ok(r.retry && !r.started);
  assert.deepStrictEqual(statuses(job), ['sendet']);
  // Danach ist der Drucker wieder da: Er kennt die Sendung nicht, also wird sie jetzt gedruckt.
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);

  const job2 = newJob(2);
  const r2 = await printqueue.step(job2(), driver(uri, { failSend: () => new Error('Bildformat wird nicht unterstützt') }));
  assert.deepStrictEqual([r2.state, r2.error], ['fehler', 'Bildformat wird nicht unterstützt']);
  printqueue.close(job2().id, 'fehler');
  assert.deepStrictEqual(statuses(job2), ['fehler', 'fehler']);
}));

test('Drucker ohne Auftragsliste: unklare Sendung wird neu gesendet', () => withPrinter({ maxCopies: 1, getJobs: false }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(`Fotobox ${job().id}-1`, job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('Auftrag von vor dieser Version, der gerade druckt: gilt als eine Sendung', () => withPrinter({}, async (uri, state) => {
  const id = await ipp.printJob(uri, await jpeg, { copies: 2 });
  const job = newJob(2, 'druckt');
  db.prepare('UPDATE print_jobs SET cups_job = ?, started_at = ? WHERE id = ?').run(`ipp:${id}`, now(), job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
  assert.deepStrictEqual(printqueue.progress(job().id), { total: 2, done: 2 });
}));

test('Abbruch durch den Drucker beendet den Auftrag mit Fehler', () => withPrinter({ maxCopies: 1, printMs: 5000 }, async (uri) => {
  const job = newJob(2);
  const first = await printqueue.step(job(), driver(uri));
  await ipp.cancelJob(uri, parseInt(first.cupsJob.slice(4), 10));
  const r = await printqueue.step(job(), driver(uri));
  assert.deepStrictEqual([r.state, r.error], ['fehler', 'Der Drucker hat den Auftrag abgebrochen']);
}));
