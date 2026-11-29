'use strict';
// Nachgebauter IPP-Drucker zum Testen ohne echten SELPHY.
//   node src/tools/fake-printer.js 8632 epson   -> zweiter Drucker als Tintendrucker (A4, 10 x 15)
//   node src/tools/fake-printer.js 8631      -> Fotobox mit FOTOBOX_PRINTER_URI=ipp://127.0.0.1:8631/ipp/print starten
// Störung simulieren:  curl "http://127.0.0.1:8631/fehler?text=OUT%20OF%20PAPER"   (ohne text = wieder bereit)
const http = require('http');
const https = require('https');
const net = require('net');

function a(tag, name, value) {
  const n = Buffer.from(name);
  let v = value;
  if (typeof value === 'number') { v = Buffer.alloc(4); v.writeInt32BE(value); } else if (!Buffer.isBuffer(value)) v = Buffer.from(String(value));
  const b = Buffer.alloc(5 + n.length + v.length);
  b.writeUInt8(tag, 0); b.writeUInt16BE(n.length, 1); n.copy(b, 3); b.writeUInt16BE(v.length, 3 + n.length); v.copy(b, 5 + n.length);
  return b;
}
const many = (tag, name, values) => values.map((v, i) => a(tag, i ? '' : name, v));
const range = (min, max) => { const b = Buffer.alloc(8); b.writeInt32BE(min, 0); b.writeInt32BE(max, 4); return b; };

function createFakePrinter({ printMs = 800, maxCopies = 99, getJobs = true, media = ['jpn_hagaki_100x148mm', 'oe_card_54x86mm'], scaling = [], ready = [], model = 'Canon SELPHY CP1500 (Nachbau)', tls = null } = {}) {
  const state = { jobs: new Map(), nextId: 1, errorText: '', reasons: [], received: [] };
  const handler = (req, res) => {
    if (req.method === 'GET') {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/fehler') { state.errorText = u.searchParams.get('text') || ''; state.reasons = (u.searchParams.get('reasons') || '').split(',').filter(Boolean); }
      res.end(JSON.stringify({ errorText: state.errorText, reasons: state.reasons, jobs: state.received.length }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const op = body.readUInt16BE(2);
      const end = findEnd(body);
      const head = (status) => { const h = Buffer.alloc(9); h.writeUInt16BE(0x0200, 0); h.writeUInt16BE(status, 2); body.copy(h, 4, 4, 8); h.writeUInt8(1, 8); return h; };
      const base = [a(0x47, 'attributes-charset', 'utf-8'), a(0x48, 'attributes-natural-language', 'en')];
      let parts;
      if (op === 0x000b) {
        const broken = !!(state.errorText || state.reasons.length);
        parts = [head(0), ...base, Buffer.from([0x04]), a(0x23, 'printer-state', broken ? 5 : [...state.jobs.values()].some((j) => j.doneAt > Date.now()) ? 4 : 3),
          ...many(0x44, 'printer-state-reasons', state.reasons.length ? state.reasons : [broken ? 'other-error' : 'none']), a(0x41, 'printer-state-message', state.errorText),
          a(0x41, 'printer-make-and-model', model), ...many(0x49, 'document-format-supported', ['image/jpeg', 'image/urf']),
          ...many(0x44, 'media-supported', media), ...many(0x44, 'print-scaling-supported', scaling), ...many(0x44, 'media-ready', ready), a(0x33, 'copies-supported', range(1, maxCopies))];
      } else if (op === 0x0002) {
        const jpeg = body.subarray(end);
        if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) parts = [head(0x040a), ...base];
        else {
          const id = state.nextId++;
          const copies = readInt(body.subarray(0, end), 'copies') || 1;
          state.jobs.set(id, { doneAt: Date.now() + printMs * copies, name: readStr(body.subarray(0, end), 'job-name') || '' });
          const sc = readStr(body.subarray(0, end), 'print-scaling');
          state.received.push({ id, copies, bytes: jpeg.length, media: readStr(body.subarray(0, end), 'media'), ...(sc ? { scaling: sc } : {}) });
          parts = [head(0), ...base, Buffer.from([0x02]), a(0x21, 'job-id', id), a(0x23, 'job-state', 5)];
        }
      } else if (op === 0x000a && getJobs) {
        // Get-Jobs: laufende oder erledigte Aufträge mit Nummer, Name und Zustand
        const done = readStr(body.subarray(0, end), 'which-jobs') === 'completed';
        const list = [...state.jobs.entries()].filter(([, j]) => (j.canceled || j.doneAt <= Date.now()) === done);
        parts = [head(0), ...base, ...list.flatMap(([id, j]) => [Buffer.from([0x02]), a(0x21, 'job-id', id), a(0x42, 'job-name', j.name), a(0x23, 'job-state', j.canceled ? 7 : done ? 9 : 5)])];
      } else if (op === 0x0009) {
        const j = state.jobs.get(readInt(body.subarray(0, end), 'job-id'));
        if (!j) parts = [head(0x0406), ...base];
        else {
          if (state.errorText || state.reasons.length) j.doneAt = Date.now() + printMs; // bei einer Störung steht der Auftrag
          parts = [head(0), ...base, Buffer.from([0x02]), a(0x23, 'job-state', j.canceled ? 7 : j.doneAt <= Date.now() ? 9 : 5)];
        }
      } else if (op === 0x0008) {
        const j = state.jobs.get(readInt(body.subarray(0, end), 'job-id'));
        if (j) j.canceled = true;
        parts = [head(0), ...base];
      } else parts = [head(0x0501), ...base];
      res.writeHead(200, { 'Content-Type': 'application/ipp' });
      res.end(Buffer.concat([...parts, Buffer.from([0x03])]));
    });
  };
  if (!tls) return { server: http.createServer(handler), state };
  // Wie der Epson: derselbe Port nimmt TLS an und beantwortet unverschlüsselte Anfragen mit HTTP 426
  const secure = https.createServer({ key: tls.key, cert: tls.cert }, handler);
  const plain = http.createServer((req, res) => { req.resume(); res.writeHead(426, { Upgrade: 'TLS/1.2, HTTP/1.1', Connection: 'Upgrade' }); res.end(); });
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.once('data', (first) => {
      sock.pause();
      sock.unshift(first);
      (first[0] === 0x16 ? secure : plain).emit('connection', sock);
      process.nextTick(() => sock.resume());
    });
  });
  return { server, state };
}

// Ende der Attribute suchen (danach folgt das Bild)
function findEnd(buf) {
  let i = 8;
  while (i < buf.length) {
    const tag = buf.readUInt8(i); i += 1;
    if (tag === 0x03) return i;
    if (tag < 0x10) continue;
    const nl = buf.readUInt16BE(i); i += 2 + nl;
    const vl = buf.readUInt16BE(i); i += 2 + vl;
  }
  return buf.length;
}
function readRaw(buf, name) {
  const key = Buffer.from(name);
  const at = buf.indexOf(Buffer.concat([Buffer.from([0x00, key.length]), key]));
  if (at < 0) return null;
  const p = at + 2 + key.length;
  return buf.subarray(p + 2, p + 2 + buf.readUInt16BE(p));
}
const readInt = (buf, name) => { const r = readRaw(buf, name); return r && r.length === 4 ? r.readInt32BE(0) : null; };
const readStr = (buf, name) => { const r = readRaw(buf, name); return r ? r.toString() : null; };

module.exports = { createFakePrinter };

if (require.main === module) {
  const port = parseInt(process.argv[2], 10) || 8631;
  // Zweites Argument "epson": Tintendrucker mit A4 und 10 x 15 statt der SELPHY-Postkarte
  const epson = process.argv[3] === 'epson' ? { media: ['iso_a4_210x297mm', 'na_index-4x6_4x6in', 'iso_a6_105x148mm'], scaling: ['auto', 'fit', 'fill'], model: 'EPSON ET-2720 Series (Nachbau)' } : {};
  createFakePrinter({ printMs: 3000, ...epson }).server.listen(port, () => console.log(`Nachgebauter Drucker: ipp://127.0.0.1:${port}/ipp/print`));
}
