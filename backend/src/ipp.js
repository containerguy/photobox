'use strict';
// Small IPP client: asks the printer directly for its state (Get-Printer-Attributes).
// This way the Photobox sees errors such as "out of paper" or "ink ribbon empty" that CUPS does not report.

const http = require('http');
const tls = require('tls');
const net = require('net');

// Printer address: IP, IP:port or full URI (ipp://192.168.1.50:631/ipp/print).
// ipps:// stands for the encrypted connection (TLS) that some printers require.
const URI_RE = /^ipp:\/\/([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?(\/[A-Za-z0-9._\/-]{0,100})?$/;
function normalizeUri(input) {
  let v = String(input || '').trim();
  if (!v) return null;
  const secure = v.slice(0, 7).toLowerCase() === 'ipps://';
  if (secure) v = v.slice(7);
  else if (v.slice(0, 6).toLowerCase() === 'ipp://') v = v.slice(6);
  const m = URI_RE.exec(`ipp://${v}`);
  if (!m) return null;
  return `${secure ? 'ipps' : 'ipp'}://${m[1]}${m[3] ? ':' + m[3] : ''}${m[4] && m[4] !== '/' ? m[4] : '/ipp/print'}`;
}
const validHost = (h) => !!normalizeUri(h);
const printerUri = (h) => normalizeUri(h);
const isTls = (uri) => String(uri).startsWith('ipps://');
const toTls = (uri) => (isTls(uri) ? uri : `ipps://${String(uri).slice(6)}`);
// The same device, whether encrypted or not and whether the default port 631 is given
function deviceKey(input) {
  const uri = normalizeUri(input);
  if (!uri) return null;
  const m = URI_RE.exec(isTls(uri) ? `ipp://${uri.slice(7)}` : uri);
  return `${m[1].toLowerCase()}:${m[3] ? parseInt(m[3], 10) : 631}${m[4]}`;
}
const sameDevice = (a, b) => { const k = deviceKey(a); return !!k && k === deviceKey(b); };
function target(input) {
  const uri = normalizeUri(input);
  if (!uri) throw new Error('Invalid printer address');
  const secure = isTls(uri);
  const m = URI_RE.exec(secure ? `ipp://${uri.slice(7)}` : uri);
  return { uri, tls: secure, hostname: m[1], port: m[3] ? parseInt(m[3], 10) : 631, path: m[4] };
}

// Printers have self-signed certificates. Instead of trusting a certificate authority, the Photobox remembers
// the certificate fingerprint at the first contact and from then on accepts only exactly that one.
let pinLookup = () => null;
const setPinLookup = (fn) => { pinLookup = fn; };

// Opens the TLS connection and checks the certificate before anything is sent.
function tlsConnect(t, timeout) {
  return new Promise((resolve, reject) => {
    // The chain of a self-signed certificate cannot be verified. The remembered fingerprint is checked instead.
    // Verification against certificate authorities is deliberately off here. It is replaced right below by the
    // comparison with the remembered fingerprint. Only the very first contact is unprotected, as with SSH.
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    const sock = tls.connect({ host: t.hostname, port: t.port, servername: net.isIP(t.hostname) ? undefined : t.hostname, rejectUnauthorized: false });
    const timer = setTimeout(() => sock.destroy(new Error('Printer does not answer')), timeout);
    sock.once('error', (e) => { clearTimeout(timer); reject(e); });
    sock.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = sock.getPeerCertificate();
      const fingerprint = cert && cert.fingerprint256 ? String(cert.fingerprint256).toUpperCase() : '';
      const expected = pinLookup(t.uri);
      if (!fingerprint || (expected && expected !== fingerprint)) {
        const err = new Error(fingerprint ? 'The certificate of the printer has changed. If that was intended, choose "Accept new certificate" for the printer in the admin UI.' : 'The printer did not provide a certificate');
        err.code = 'TLS_PIN';
        sock.destroy();
        return reject(err);
      }
      resolve({ sock, fingerprint });
    });
  });
}

const TAG = { int: 0x21, bool: 0x22, enum: 0x23, text: 0x41, name: 0x42, keyword: 0x44, uri: 0x45, charset: 0x47, lang: 0x48, mime: 0x49 };
const OP = { printJob: 0x0002, cancelJob: 0x0008, getJob: 0x0009, getJobs: 0x000a, getPrinter: 0x000b };

function attr(tag, name, value) {
  const n = Buffer.from(name);
  let v;
  if (tag === TAG.int || tag === TAG.enum) { v = Buffer.alloc(4); v.writeInt32BE(value); } else v = Buffer.from(String(value));
  const b = Buffer.alloc(5 + n.length + v.length);
  b.writeUInt8(tag, 0);
  b.writeUInt16BE(n.length, 1);
  n.copy(b, 3);
  b.writeUInt16BE(v.length, 3 + n.length);
  v.copy(b, 5 + n.length);
  return b;
}
// Several values: the name is only on the first one
const attrs = (tag, name, values) => values.map((v, i) => attr(tag, i === 0 ? name : '', v));

let requestId = 0;
function buildRequest(op, uri, opAttrs = [], jobAttrs = [], data = null) {
  const head = Buffer.alloc(9);
  head.writeUInt16BE(0x0200, 0); // IPP 2.0
  head.writeUInt16BE(op, 2);
  head.writeUInt32BE((requestId = (requestId % 0x7fffffff) + 1), 4);
  head.writeUInt8(0x01, 8); // operation attributes
  const parts = [head, attr(TAG.charset, 'attributes-charset', 'utf-8'), attr(TAG.lang, 'attributes-natural-language', 'en'), attr(TAG.uri, 'printer-uri', uri), ...opAttrs];
  if (jobAttrs.length) parts.push(Buffer.from([0x02]), ...jobAttrs);
  parts.push(Buffer.from([0x03]));
  if (data) parts.push(data);
  return Buffer.concat(parts);
}

// Read a response: name -> list of values
function parseResponse(buf) {
  if (buf.length < 9) throw new Error('Response too short');
  const out = { statusCode: buf.readUInt16BE(2), attrs: {} };
  let i = 8;
  let last = null;
  while (i < buf.length) {
    const tag = buf.readUInt8(i); i += 1;
    if (tag === 0x03) break;
    if (tag < 0x10) continue; // start of a group
    if (i + 2 > buf.length) break;
    const nl = buf.readUInt16BE(i); i += 2;
    const name = buf.toString('utf8', i, i + nl); i += nl;
    if (i + 2 > buf.length) break;
    const vl = buf.readUInt16BE(i); i += 2;
    const raw = buf.subarray(i, i + vl); i += vl;
    let value;
    if ((tag === TAG.int || tag === TAG.enum) && vl === 4) value = raw.readInt32BE(0);
    else if (tag === TAG.bool) value = raw[0] === 1;
    else if (tag === 0x33 && vl === 8) value = { min: raw.readInt32BE(0), max: raw.readInt32BE(4) }; // rangeOfInteger
    else if (tag === 0x34 || tag === 0x37 || tag === 0x4a) continue; // collections are not needed
    else value = raw.toString('utf8');
    const key = name || last;
    if (!key) continue;
    last = key;
    (out.attrs[key] = out.attrs[key] || []).push(value);
  }
  return out;
}

async function send(input, body, timeout = 8000) {
  const t = target(input);
  const secure = t.tls ? await tlsConnect(t, Math.min(timeout, 8000)) : null;
  return new Promise((resolve, reject) => {
    const opts = { hostname: t.hostname, port: t.port, path: t.path, method: 'POST', timeout, headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length, Connection: 'close' } };
    // The verified TLS connection is used directly. Without "agent" Node uses createConnection for it.
    if (secure) opts.createConnection = () => secure.sock; else opts.agent = false;
    const req = http.request(opts, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 500_000) req.destroy(new Error('Response too large')); else chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          const err = new Error(res.statusCode === 426 ? 'The printer requires an encrypted connection (HTTP 426)' : `Printer answers with HTTP ${res.statusCode}`);
          err.httpStatus = res.statusCode;
          return reject(err);
        }
        try { const raw = Buffer.concat(chunks); resolve({ ...parseResponse(raw), raw, fingerprint: secure ? secure.fingerprint : null }); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Printer does not answer')));
    req.on('error', (e) => { if (secure) secure.sock.destroy(); reject(e); });
    req.on('close', () => { if (secure) secure.sock.destroy(); });
    req.end(body);
  });
}

const STATUS_ATTRS = ['printer-state', 'printer-state-reasons', 'printer-state-message', 'printer-make-and-model'];
const CAPABILITY_ATTRS = ['document-format-supported', 'media-supported', 'media-default', 'copies-supported', 'operations-supported', 'print-scaling-supported', 'media-ready'];

async function queryPrinter(input, timeout, requested) {
  const t = target(input);
  return send(input, buildRequest(OP.getPrinter, t.uri, attrs(TAG.keyword, 'requested-attributes', requested)), timeout);
}
const getPrinterAttributes = async (input, timeout = 5000, requested = STATUS_ATTRS) => (await queryPrinter(input, timeout, requested)).attrs;

// What the printer can do: does it accept JPEG, what does it call the postcard, can it print several copies at once?
// Two sizes are both commonly called "10 x 15": the postcard 100 x 148 mm (SELPHY) and the 4 x 6 inch photo paper,
// i.e. 101.6 x 152.4 mm (inkjet printers). The choice goes in this order: what the printer reports as loaded,
// then the postcard for a SELPHY and the photo paper for all others, then borderless before bordered.
function pickMedia(list, { ready = [], model = '' } = {}) {
  const isPostcard = (c) => /100x148|hagaki|postcard/i.test(c);
  const cands = (list || []).map(String).filter((c) => isPostcard(c) || /4x6/i.test(c));
  const loaded = new Set((ready || []).map(String));
  const selphy = /selphy/i.test(model);
  const rank = (c) => (loaded.has(c) ? 0 : 4) + (isPostcard(c) === selphy ? 0 : 2) + (/borderless|fullbleed/i.test(c) ? 0 : 1);
  cands.sort((a, b) => rank(a) - rank(b));
  return cands[0] || null;
}
async function getCapabilities(input) {
  const r = await queryPrinter(input, 8000, [...STATUS_ATTRS, ...CAPABILITY_ATTRS]);
  const a = r.attrs;
  const formats = (a['document-format-supported'] || []).map(String);
  const copies = (a['copies-supported'] || [])[0];
  return {
    jpeg: formats.includes('image/jpeg'), formats,
    media: pickMedia(a['media-supported'], { ready: a['media-ready'], model: String((a['printer-make-and-model'] || [''])[0] || '') }),
    mediaReady: (a['media-ready'] || []).map(String).slice(0, 20),
    mediaList: [...new Set((a['media-supported'] || []).map(String))].filter((m) => /^[A-Za-z0-9._-]{1,80}$/.test(m)).slice(0, 120),
    mediaDefault: String((a['media-default'] || [''])[0] || ''),
    scaling: (a['print-scaling-supported'] || []).map(String),
    maxCopies: copies && typeof copies === 'object' ? copies.max : 1,
    model: String((a['printer-make-and-model'] || [''])[0] || ''),
    tlsFingerprint: r.fingerprint || null,
  };
}

const IPP_ERRORS = { 0x0400: 'invalid request', 0x0401: 'forbidden', 0x0403: 'not authorized', 0x0406: 'printer not found', 0x040a: 'image format not supported', 0x040b: 'setting not supported', 0x0506: 'printer is not accepting jobs right now', 0x0507: 'printer is busy' };

// Send a JPEG straight to the printer. Returns the printer's job number.
async function printJob(input, jpeg, { copies = 1, media = null, scaling = null, name = 'Photobox' } = {}) {
  const t = target(input);
  const op = [attr(TAG.name, 'requesting-user-name', 'photobox'), attr(TAG.name, 'job-name', name), attr(TAG.mime, 'document-format', 'image/jpeg')];
  const job = [];
  if (copies > 1) job.push(attr(TAG.int, 'copies', copies));
  if (media) job.push(attr(TAG.keyword, 'media', media));
  if (scaling) job.push(attr(TAG.keyword, 'print-scaling', scaling));
  let r;
  try { r = await send(input, buildRequest(OP.printJob, t.uri, op, job, jpeg), 60000); } catch (e) { e.retry = true; throw e; } // network problem: try again later
  if (r.statusCode >= 0x0100) {
    const err = new Error(`Printer refuses the job: ${IPP_ERRORS[r.statusCode] || 'error 0x' + r.statusCode.toString(16)}`);
    err.retry = r.statusCode >= 0x0500; // printer busy or not accepting jobs right now
    throw err;
  }
  const id = (r.attrs['job-id'] || [])[0];
  if (typeof id !== 'number') throw new Error('Printer did not return a job number');
  return id;
}

// State of a job: 'aktiv' (active), 'fertig' (done), 'abgebrochen' (cancelled) or 'unbekannt' (unknown: the printer forgot it)
async function jobState(input, jobId) {
  const t = target(input);
  const r = await send(input, buildRequest(OP.getJob, t.uri, [attr(TAG.int, 'job-id', jobId), ...attrs(TAG.keyword, 'requested-attributes', ['job-state', 'job-state-reasons'])]), 5000);
  if (r.statusCode >= 0x0400) return 'unbekannt';
  const st = (r.attrs['job-state'] || [])[0];
  if (st === 9) return 'fertig';
  if (st === 7 || st === 8) return 'abgebrochen';
  return 'aktiv';
}

// Read a response with several jobs: per job a list name -> values
function parseJobs(buf) {
  const jobs = [];
  let cur = null;
  let last = null;
  let i = 8;
  while (i < buf.length) {
    const tag = buf.readUInt8(i); i += 1;
    if (tag === 0x03) break;
    if (tag < 0x10) { cur = tag === 0x02 ? {} : null; if (cur) jobs.push(cur); last = null; continue; }
    if (i + 2 > buf.length) break;
    const nl = buf.readUInt16BE(i); i += 2;
    const name = buf.toString('utf8', i, i + nl); i += nl;
    if (i + 2 > buf.length) break;
    const vl = buf.readUInt16BE(i); i += 2;
    const raw = buf.subarray(i, i + vl); i += vl;
    const key = name || last;
    if (!cur || !key) continue;
    last = key;
    (cur[key] = cur[key] || []).push((tag === TAG.int || tag === TAG.enum) && vl === 4 ? raw.readInt32BE(0) : raw.toString('utf8'));
  }
  return jobs;
}

// Looks up a job by its name, among running and finished jobs. Returns the job number or null.
// Throws when the printer does not answer. If the printer does not know the query, the job counts as not found.
async function findJob(input, name) {
  const t = target(input);
  for (const which of ['not-completed', 'completed']) {
    const r = await send(input, buildRequest(OP.getJobs, t.uri, [attr(TAG.name, 'requesting-user-name', 'photobox'), attr(TAG.int, 'limit', 50),
      attr(TAG.keyword, 'which-jobs', which), ...attrs(TAG.keyword, 'requested-attributes', ['job-id', 'job-name', 'job-state'])]), 5000);
    if (r.statusCode >= 0x0400) continue;
    const hit = parseJobs(r.raw).filter((j) => (j['job-name'] || [])[0] === name && typeof (j['job-id'] || [])[0] === 'number');
    if (hit.length) return Math.max(...hit.map((j) => j['job-id'][0]));
  }
  return null;
}

async function cancelJob(input, jobId) {
  const t = target(input);
  const cancelAs = async (user) => {
    const r = await send(input, buildRequest(OP.cancelJob, t.uri, [attr(TAG.int, 'job-id', jobId), attr(TAG.name, 'requesting-user-name', user)]), 5000);
    // The printer answers HTTP 200 even when it refuses; the refusal is in the IPP status code
    if (r.statusCode >= 0x0400) throw Object.assign(new Error(`Printer refuses to cancel: ${IPP_ERRORS[r.statusCode] || 'error 0x' + r.statusCode.toString(16)}`), { ippStatus: r.statusCode });
  };
  // Jobs sent before the rename belong to the user "fotobox"; printers that check the owner only accept that name
  try { await cancelAs('photobox'); } catch (e) {
    if (!(e.ippStatus >= 0x0400 && e.ippStatus < 0x0500)) throw e;
    await cancelAs('fotobox').catch((e2) => { throw Object.assign(e, { cause: e2 }); });
  }
}

// Translate the state into plain text. The SELPHY reports errors partly as keywords, partly only as text.
// The codes are stored values and stay as they are.
const PROBLEMS = [
  { code: 'papier', text: 'Out of paper. Add paper.', reason: /^media-(empty|needed)|^input-tray-missing/, message: /out of paper|no paper|paper (is )?empty/i },
  { code: 'farbband', text: 'Out of ink. Replace the ink cassette or ink.', reason: /^marker-supply-empty|^marker-ink-empty|^toner-empty/, message: /ink (is )?(used up|empty)|no ink|out of ink|ink cassette.*(empty|used)/i },
  { code: 'stau', text: 'Paper jam. Remove the paper carefully.', reason: /^media-jam/, message: /paper jam|jam/i },
  { code: 'falsch', text: 'Paper and ink ribbon do not match or are loaded wrongly.', reason: /^media-incompatible|^marker-supply-incompatible|incompatible|mismatch/, message: /wrong|incorrect|mismatch|incompatible|cannot use/i },
  { code: 'klappe', text: 'A cover is open or the cassette is missing.', reason: /^(cover|door|interlock)-open|^marker-supply-missing|^output-tray-missing/, message: /cover.*open|no (ink )?cassette/i },
];

function interpret(attrs) {
  const state = (attrs['printer-state'] || [3])[0];
  const reasons = (attrs['printer-state-reasons'] || []).map(String).filter((r) => r && r !== 'none');
  const message = String((attrs['printer-state-message'] || [''])[0] || '');
  const problems = [];
  for (const p of PROBLEMS) {
    if (reasons.some((r) => p.reason.test(r)) || p.message.test(message)) problems.push({ code: p.code, text: p.text });
  }
  const hard = reasons.filter((r) => /-error$/.test(r) || r === 'other');
  if (!problems.length && (state === 5 || hard.length)) {
    problems.push({ code: 'sonstiges', text: `The printer reports an error${message ? `: ${message}` : ''}. Please check the printer display.` });
  }
  return {
    state: state === 4 ? 'printing' : state === 5 ? 'stopped' : 'idle',
    reasons, message, problems,
    model: String((attrs['printer-make-and-model'] || [''])[0] || ''),
  };
}

module.exports = { normalizeUri, validHost, printerUri, isTls, toTls, sameDevice, setPinLookup, getPrinterAttributes, getCapabilities, printJob, jobState, cancelJob, findJob, parseJobs, interpret, pickMedia, parseResponse };
