'use strict';
// Kleiner IPP-Client: fragt den Drucker direkt nach seinem Zustand (Get-Printer-Attributes).
// So sieht die Fotobox Fehler wie "Papier leer" oder "Farbband leer", die CUPS nicht meldet.

const http = require('http');

// Adresse des Druckers: IP, IP:Port oder vollständige URI (ipp://192.168.1.50:631/ipp/print)
const URI_RE = /^ipp:\/\/([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?(\/[A-Za-z0-9._\/-]{0,100})?$/;
function normalizeUri(input) {
  let v = String(input || '').trim();
  if (!v) return null;
  if (!/^ipp:\/\//i.test(v)) v = `ipp://${v}`;
  else v = 'ipp://' + v.slice(6);
  const m = URI_RE.exec(v);
  if (!m) return null;
  return `ipp://${m[1]}${m[3] ? ':' + m[3] : ''}${m[4] && m[4] !== '/' ? m[4] : '/ipp/print'}`;
}
const validHost = (h) => !!normalizeUri(h);
const printerUri = (h) => normalizeUri(h);
function target(input) {
  const uri = normalizeUri(input);
  if (!uri) throw new Error('Ungültige Druckeradresse');
  const m = URI_RE.exec(uri);
  return { uri, hostname: m[1], port: m[3] ? parseInt(m[3], 10) : 631, path: m[4] };
}

const TAG = { int: 0x21, bool: 0x22, enum: 0x23, text: 0x41, name: 0x42, keyword: 0x44, uri: 0x45, charset: 0x47, lang: 0x48, mime: 0x49 };
const OP = { printJob: 0x0002, cancelJob: 0x0008, getJob: 0x0009, getPrinter: 0x000b };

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
// Mehrere Werte: der Name steht nur beim ersten
const attrs = (tag, name, values) => values.map((v, i) => attr(tag, i === 0 ? name : '', v));

let requestId = 0;
function buildRequest(op, uri, opAttrs = [], jobAttrs = [], data = null) {
  const head = Buffer.alloc(9);
  head.writeUInt16BE(0x0200, 0); // IPP 2.0
  head.writeUInt16BE(op, 2);
  head.writeUInt32BE((requestId = (requestId % 0x7fffffff) + 1), 4);
  head.writeUInt8(0x01, 8); // Operation-Attribute
  const parts = [head, attr(TAG.charset, 'attributes-charset', 'utf-8'), attr(TAG.lang, 'attributes-natural-language', 'en'), attr(TAG.uri, 'printer-uri', uri), ...opAttrs];
  if (jobAttrs.length) parts.push(Buffer.from([0x02]), ...jobAttrs);
  parts.push(Buffer.from([0x03]));
  if (data) parts.push(data);
  return Buffer.concat(parts);
}

// Antwort lesen: Name -> Liste der Werte
function parseResponse(buf) {
  if (buf.length < 9) throw new Error('Antwort zu kurz');
  const out = { statusCode: buf.readUInt16BE(2), attrs: {} };
  let i = 8;
  let last = null;
  while (i < buf.length) {
    const tag = buf.readUInt8(i); i += 1;
    if (tag === 0x03) break;
    if (tag < 0x10) continue; // Gruppenanfang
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
    else if (tag === 0x34 || tag === 0x37 || tag === 0x4a) continue; // Collections werden nicht gebraucht
    else value = raw.toString('utf8');
    const key = name || last;
    if (!key) continue;
    last = key;
    (out.attrs[key] = out.attrs[key] || []).push(value);
  }
  return out;
}

function send(input, body, timeout = 8000) {
  const t = target(input);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: t.hostname, port: t.port, path: t.path, method: 'POST', timeout, headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 500_000) req.destroy(new Error('Antwort zu groß')); else chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`Drucker antwortet mit HTTP ${res.statusCode}`));
        try { resolve(parseResponse(Buffer.concat(chunks))); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Drucker antwortet nicht')));
    req.on('error', reject);
    req.end(body);
  });
}

const STATUS_ATTRS = ['printer-state', 'printer-state-reasons', 'printer-state-message', 'printer-make-and-model'];
const CAPABILITY_ATTRS = ['document-format-supported', 'media-supported', 'media-default', 'copies-supported', 'operations-supported', 'print-scaling-supported'];

async function getPrinterAttributes(input, timeout = 5000, requested = STATUS_ATTRS) {
  const t = target(input);
  const r = await send(input, buildRequest(OP.getPrinter, t.uri, attrs(TAG.keyword, 'requested-attributes', requested)), timeout);
  return r.attrs;
}

// Was der Drucker kann: nimmt er JPEG an, wie heißt bei ihm die Postkarte, kann er mehrere Abzüge auf einmal?
function pickMedia(list) {
  const cands = (list || []).map(String).filter((c) => /100x148|hagaki|postcard|4x6/i.test(c));
  const rank = (c) => (/100x148|hagaki|postcard/i.test(c) ? 0 : 2) + (/borderless|fullbleed/i.test(c) ? 0 : 1);
  cands.sort((a, b) => rank(a) - rank(b));
  return cands[0] || null;
}
async function getCapabilities(input) {
  const a = await getPrinterAttributes(input, 8000, [...STATUS_ATTRS, ...CAPABILITY_ATTRS]);
  const formats = (a['document-format-supported'] || []).map(String);
  const copies = (a['copies-supported'] || [])[0];
  return {
    jpeg: formats.includes('image/jpeg'), formats,
    media: pickMedia(a['media-supported']),
    mediaList: [...new Set((a['media-supported'] || []).map(String))].filter((m) => /^[A-Za-z0-9._-]{1,80}$/.test(m)).slice(0, 120),
    mediaDefault: String((a['media-default'] || [''])[0] || ''),
    scaling: (a['print-scaling-supported'] || []).map(String),
    maxCopies: copies && typeof copies === 'object' ? copies.max : 1,
    model: String((a['printer-make-and-model'] || [''])[0] || ''),
  };
}

const IPP_ERRORS = { 0x0400: 'Anfrage ungültig', 0x0401: 'verboten', 0x0403: 'nicht berechtigt', 0x0406: 'Drucker nicht gefunden', 0x040a: 'Bildformat wird nicht unterstützt', 0x040b: 'Einstellung wird nicht unterstützt', 0x0506: 'Drucker nimmt gerade keine Aufträge an', 0x0507: 'Drucker ist beschäftigt' };

// JPEG direkt an den Drucker schicken. Liefert die Auftragsnummer des Druckers.
async function printJob(input, jpeg, { copies = 1, media = null, scaling = null, name = 'Fotobox' } = {}) {
  const t = target(input);
  const op = [attr(TAG.name, 'requesting-user-name', 'fotobox'), attr(TAG.name, 'job-name', name), attr(TAG.mime, 'document-format', 'image/jpeg')];
  const job = [];
  if (copies > 1) job.push(attr(TAG.int, 'copies', copies));
  if (media) job.push(attr(TAG.keyword, 'media', media));
  if (scaling) job.push(attr(TAG.keyword, 'print-scaling', scaling));
  let r;
  try { r = await send(input, buildRequest(OP.printJob, t.uri, op, job, jpeg), 60000); } catch (e) { e.retry = true; throw e; } // Netzproblem: später noch einmal
  if (r.statusCode >= 0x0100) {
    const err = new Error(`Drucker lehnt den Auftrag ab: ${IPP_ERRORS[r.statusCode] || 'Fehler 0x' + r.statusCode.toString(16)}`);
    err.retry = r.statusCode >= 0x0500; // Drucker beschäftigt oder nimmt gerade nichts an
    throw err;
  }
  const id = (r.attrs['job-id'] || [])[0];
  if (typeof id !== 'number') throw new Error('Drucker hat keine Auftragsnummer geliefert');
  return id;
}

// Zustand eines Auftrags: 'aktiv', 'fertig', 'abgebrochen' oder 'unbekannt' (Drucker kennt ihn nicht mehr)
async function jobState(input, jobId) {
  const t = target(input);
  const r = await send(input, buildRequest(OP.getJob, t.uri, [attr(TAG.int, 'job-id', jobId), ...attrs(TAG.keyword, 'requested-attributes', ['job-state', 'job-state-reasons'])]), 5000);
  if (r.statusCode >= 0x0400) return 'unbekannt';
  const st = (r.attrs['job-state'] || [])[0];
  if (st === 9) return 'fertig';
  if (st === 7 || st === 8) return 'abgebrochen';
  return 'aktiv';
}

async function cancelJob(input, jobId) {
  const t = target(input);
  await send(input, buildRequest(OP.cancelJob, t.uri, [attr(TAG.int, 'job-id', jobId), attr(TAG.name, 'requesting-user-name', 'fotobox')]), 5000);
}

// Zustand in Klartext übersetzen. Der SELPHY meldet Fehler teils als Schlüsselwort, teils nur als Text.
const PROBLEMS = [
  { code: 'papier', text: 'Papier leer. Papier nachlegen.', reason: /^media-(empty|needed)|^input-tray-missing/, message: /out of paper|no paper|paper (is )?empty/i },
  { code: 'farbband', text: 'Farbe leer. Farbkassette oder Tinte wechseln.', reason: /^marker-supply-empty|^marker-ink-empty|^toner-empty/, message: /ink (is )?(used up|empty)|no ink|out of ink|ink cassette.*(empty|used)/i },
  { code: 'stau', text: 'Papierstau. Papier vorsichtig entfernen.', reason: /^media-jam/, message: /paper jam|jam/i },
  { code: 'falsch', text: 'Papier und Farbband passen nicht zusammen oder sind falsch eingelegt.', reason: /^media-incompatible|^marker-supply-incompatible|incompatible|mismatch/, message: /wrong|incorrect|mismatch|incompatible|cannot use/i },
  { code: 'klappe', text: 'Eine Klappe ist offen oder die Kassette fehlt.', reason: /^(cover|door|interlock)-open|^marker-supply-missing|^output-tray-missing/, message: /cover.*open|no (ink )?cassette/i },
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
    problems.push({ code: 'sonstiges', text: `Der Drucker meldet einen Fehler${message ? `: ${message}` : ''}. Bitte am Display des Druckers nachsehen.` });
  }
  return {
    state: state === 4 ? 'printing' : state === 5 ? 'stopped' : 'idle',
    reasons, message, problems,
    model: String((attrs['printer-make-and-model'] || [''])[0] || ''),
  };
}

module.exports = { normalizeUri, validHost, printerUri, getPrinterAttributes, getCapabilities, printJob, jobState, cancelJob, interpret, pickMedia, parseResponse };
