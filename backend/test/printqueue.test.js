'use strict';
// Print queue per copy: survives restarts without missing and without duplicate copies.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-queue-'));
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
// Driver as in printing.js, but directly against the simulated printer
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
// Steps until the job is done or fails. Each step gets a new driver, as after a restart.
async function runToEnd(job, make, max = 60) {
  for (let i = 0; i < max; i++) {
    const r = await printqueue.step(job(), make());
    if (r.started) db.prepare("UPDATE print_jobs SET status = 'druckt', cups_job = ? WHERE id = ?").run(r.cupsJob, job().id);
    if (r.state !== 'aktiv') return r;
    await sleep(25);
  }
  throw new Error('Job did not finish');
}
const statuses = (job) => printqueue.rows(job().id).map((r) => r.status);

test('Printer prints one at a time: three copies, three submissions, each with its own name', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(3);
  const counted = [];
  const r = await runToEnd(job, () => driver(uri, { counted }));
  assert.strictEqual(r.state, 'fertig');
  assert.deepStrictEqual(state.received.map((x) => x.copies), [1, 1, 1]);
  assert.deepStrictEqual([...state.jobs.values()].map((j) => j.name), [1, 2, 3].map((n) => `Photobox ${job().id}-${n}`));
  assert.deepStrictEqual(statuses(job), ['fertig', 'fertig', 'fertig']);
  assert.deepStrictEqual(counted, [1, 1, 1]);
}));

test('Printer handles several copies: one submission for all', () => withPrinter({}, async (uri, state) => {
  const job = newJob(3);
  const counted = [];
  assert.strictEqual((await runToEnd(job, () => driver(uri, { atOnce: 99, counted }))).state, 'fertig');
  assert.deepStrictEqual(state.received.map((x) => x.copies), [3]);
  assert.deepStrictEqual(counted, [3]);
}));

test('Restart in the middle of a job: the rest is printed, nothing twice', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(3);
  // The first copy goes out, then the service "crashes": only what is in the database remains.
  const first = await printqueue.step(job(), driver(uri));
  assert.strictEqual(first.started, true);
  db.prepare("UPDATE print_jobs SET status = 'druckt', cups_job = ? WHERE id = ?").run(first.cupsJob, job().id);
  assert.deepStrictEqual(statuses(job), ['gesendet', 'wartet', 'wartet']);
  await sleep(80);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 3, 'exactly three prints at the printer');
  assert.deepStrictEqual(statuses(job), ['fertig', 'fertig', 'fertig']);
}));

test('Crash while sending, the printer got the job: it is found again and not printed twice', () => withPrinter({ maxCopies: 1, printMs: 60 }, async (uri, state) => {
  const job = newJob(2);
  printqueue.ensureCopies(job());
  // State as after a crash: the database says "sendet" (sending), but the printer already has the submission.
  const name = `Photobox ${job().id}-1`;
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ?, sent_at = ? WHERE job_id = ? AND no = 1").run(name, now(), job().id);
  const atPrinter = await ipp.printJob(uri, await jpeg, { copies: 1, name });
  const d = driver(uri);
  const r = await printqueue.step(job(), d);
  assert.strictEqual(r.started, true);
  assert.strictEqual(r.cupsJob, `ipp:${atPrinter}`);
  assert.match(d.notes[0], /found submission/i);
  assert.strictEqual(state.received.length, 1, 'no second print');
  db.prepare("UPDATE print_jobs SET status = 'druckt' WHERE id = ?").run(job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 2, 'exactly two prints in total');
}));

test('Finding again also works when the printer has finished meanwhile', () => withPrinter({ maxCopies: 1, printMs: 10 }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  const name = `Photobox ${job().id}-1`;
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(name, job().id);
  await ipp.printJob(uri, await jpeg, { copies: 1, name });
  await sleep(40);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('Crash while sending, the printer got nothing: it is sent again', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(`Photobox ${job().id}-1`, job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('Printer unreachable with an unclear submission: wait, do not blindly print again', async () => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = 'Photobox x-1' WHERE job_id = ?").run(job().id);
  const r = await printqueue.step(job(), driver('ipp://127.0.0.1:9/ipp/print'));
  assert.strictEqual(r.state, 'aktiv');
  assert.ok(r.retry);
  assert.deepStrictEqual(statuses(job), ['sendet']);
});

test('A network error while sending leaves the copy on "sendet", a final refusal ends the job', () => withPrinter({ maxCopies: 1 }, async (uri, state) => {
  const job = newJob(1);
  const network = () => Object.assign(new Error('Connection lost'), { retry: true });
  const r = await printqueue.step(job(), driver(uri, { failSend: network }));
  assert.strictEqual(r.state, 'aktiv');
  assert.ok(r.retry && !r.started);
  assert.deepStrictEqual(statuses(job), ['sendet']);
  // Then the printer is back: it does not know the submission, so it is printed now.
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);

  const job2 = newJob(2);
  const r2 = await printqueue.step(job2(), driver(uri, { failSend: () => new Error('image format not supported') }));
  assert.deepStrictEqual([r2.state, r2.error], ['fehler', 'image format not supported']);
  printqueue.close(job2().id, 'fehler');
  assert.deepStrictEqual(statuses(job2), ['fehler', 'fehler']);
}));

test('Printer without a job list: an unclear submission is sent again', () => withPrinter({ maxCopies: 1, getJobs: false }, async (uri, state) => {
  const job = newJob(1);
  printqueue.ensureCopies(job());
  db.prepare("UPDATE print_copies SET status = 'sendet', send_name = ? WHERE job_id = ?").run(`Photobox ${job().id}-1`, job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
}));

test('A job from before this version that is printing right now counts as one submission', () => withPrinter({}, async (uri, state) => {
  const id = await ipp.printJob(uri, await jpeg, { copies: 2 });
  const job = newJob(2, 'druckt');
  db.prepare('UPDATE print_jobs SET cups_job = ?, started_at = ? WHERE id = ?').run(`ipp:${id}`, now(), job().id);
  assert.strictEqual((await runToEnd(job, () => driver(uri))).state, 'fertig');
  assert.strictEqual(state.received.length, 1);
  assert.deepStrictEqual(printqueue.progress(job().id), { total: 2, done: 2 });
}));

test('A cancel by the printer ends the job with an error', () => withPrinter({ maxCopies: 1, printMs: 5000 }, async (uri) => {
  const job = newJob(2);
  const first = await printqueue.step(job(), driver(uri));
  await ipp.cancelJob(uri, parseInt(first.cupsJob.slice(4), 10));
  const r = await printqueue.step(job(), driver(uri));
  assert.deepStrictEqual([r.state, r.error], ['fehler', 'The printer cancelled the job']);
}));
