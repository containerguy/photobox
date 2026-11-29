'use strict';
// Bildverarbeitung: neu kodieren (entfernt alle Metadaten inkl. GPS), Abzug 10x15 mit Banner im gewählten Design, Vorschaubild.

const fs = require('fs');
const path = require('path');
require('./fonts'); // muss vor sharp stehen
const sharp = require('sharp');
const cfg = require('./config');
const designs = require('./designs');

const PHOTO_DIR = path.join(cfg.dataDir, 'photos');
const { SIZES } = designs;
const PRINT_W = SIZES.quer.w;
const PRINT_H = SIZES.quer.h;
const MAX_ZOOM = 4;

// print = Abzug, wie er angezeigt und verschickt wird. druck = derselbe Abzug, bei Hochformat um 90° gedreht,
// weil der Drucker das Papier immer quer erwartet.
const VARIANTS = ['orig', 'print', 'thumb', 'druck'];

function filePath(id, variant) {
  // Feste Länge, verankert: läuft in linearer Zeit.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (!/^[a-f0-9]{24}$/.test(id) || !VARIANTS.includes(variant)) throw new Error('ungültig');
  return path.join(PHOTO_DIR, `${id}.${variant}.jpg`);
}

const escapeXml = designs.escapeXml;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);

// Angaben zum Abzug prüfen und auf erlaubte Werte bringen
function normLayout(l = {}) {
  return {
    design: designs.get(l.design) ? String(l.design) : 'klassisch',
    orientation: designs.validOrientation(l.orientation) ? l.orientation : 'quer',
    cx: clamp(num(l.cx, 0.5), 0, 1),
    cy: clamp(num(l.cy, 0.5), 0, 1),
    zoom: clamp(num(l.zoom, 1), 1, MAX_ZOOM),
    text: designs.TEXT_MODES.includes(l.text) ? l.text : 'party',
  };
}

// Welcher Teil des Originals landet auf dem Abzug? Die Web-UI rechnet genauso (frontend/js/layout.js).
// zoom 1 füllt die Fotofläche gerade so, cx/cy ist die Mitte des Ausschnitts als Anteil des Originals.
function cropRect(iw, ih, target, l) {
  const scale = Math.max(target.w / iw, target.h / ih) * l.zoom;
  const w = Math.min(iw, Math.max(1, Math.round(target.w / scale)));
  const h = Math.min(ih, Math.max(1, Math.round(target.h / scale)));
  const left = clamp(Math.round(l.cx * iw - w / 2), 0, iw - w);
  const top = clamp(Math.round(l.cy * ih - h / 2), 0, ih - h);
  return { left, top, width: w, height: h };
}

// Erst in eine Nebendatei schreiben, dann umbenennen: wer gerade druckt oder lädt, sieht nie eine halbe Datei.
async function writeJpeg(pipeline, file, quality) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await pipeline.jpeg({ quality }).toFile(tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* gab es nicht */ }
    throw e;
  }
}

// Alles, was Schrift rendert (SVG mit Text), läuft nacheinander. Die Schriftverwaltung unter sharp
// (fontconfig, pango) verträgt gleichzeitige Aufrufe nicht zuverlässig: In der Pipeline ist der Prozess
// dabei zweimal abgestürzt. Bei zwei Uploads im selben Moment könnte das auch im Betrieb passieren.
let textChain = Promise.resolve();
function textSerial(fn) {
  const run = textChain.then(fn, fn);
  textChain = run.catch(() => {});
  return run;
}

// Abzug, Vorschaubild und (bei Hochformat) die gedrehte Druckdatei aus dem Original erzeugen
async function renderPrint(id, layout, text) {
  const l = normLayout(layout);
  const d = designs.get(l.design);
  const size = SIZES[l.orientation];
  const target = d.rect(l.orientation);
  const orig = filePath(id, 'orig');
  const meta = await sharp(orig).metadata();
  const photo = await sharp(orig).extract(cropRect(meta.width, meta.height, target, l)).resize(target.w, target.h, { fit: 'fill' }).toBuffer();
  const layers = [{ input: photo, top: target.y, left: target.x }];
  const svg = designs.overlaySvg(l.design, l.orientation, text);
  if (d.svg(l.orientation, text)) layers.push({ input: Buffer.from(svg), top: 0, left: 0 });
  const print = await textSerial(() => sharp({ create: { width: size.w, height: size.h, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 92 }).toBuffer());
  await writeJpeg(sharp(print), filePath(id, 'print'), 92);
  await writeJpeg(sharp(print).resize(480, 480, { fit: 'inside' }), filePath(id, 'thumb'), 78);
  const druck = filePath(id, 'druck');
  if (l.orientation === 'hoch') await writeJpeg(sharp(print).rotate(90), druck, 92);
  else { try { fs.unlinkSync(druck); } catch { /* gab es nicht */ } }
  return l;
}

// Diese Datei geht an den Drucker: immer 1872 x 1248
function printFile(id) {
  const druck = filePath(id, 'druck');
  return fs.existsSync(druck) ? druck : filePath(id, 'print');
}

// Upload verarbeiten. Wirft bei ungültigen Bildern.
// layout.orientation darf fehlen: dann entscheidet das Seitenverhältnis des Fotos.
async function processUpload(id, buffer, layout, text) {
  const img = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'error' });
  const meta = await img.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('Nur JPEG, PNG oder WebP erlaubt');
  const orig = filePath(id, 'orig');
  // Neu kodieren entfernt alle Metadaten (EXIF, GPS, Gerätename). rotate() wendet vorher die EXIF-Drehung an;
  // sharp schreibt ohne withMetadata() keine Metadaten mit.
  const info = await img.rotate().resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(orig);
  const orientation = designs.validOrientation(layout.orientation) ? layout.orientation : (info.height > info.width ? 'hoch' : 'quer');
  const used = await renderPrint(id, { ...layout, orientation }, text);
  return { width: info.width, height: info.height, layout: used };
}

async function testImage(text) {
  const file = path.join(PHOTO_DIR, 'testdruck.jpg');
  const svg = Buffer.from(
    `<svg width="${PRINT_W}" height="${PRINT_H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#fff"/>
      <rect x="40" y="40" width="${PRINT_W - 80}" height="${PRINT_H - 80}" fill="none" stroke="#C8336A" stroke-width="12"/>
      <text x="50%" y="45%" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="110" font-weight="bold" fill="#222">Fotobox Testdruck</text>
      <text x="50%" y="60%" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="56" fill="#444">${escapeXml(text)}</text>
    </svg>`
  );
  await textSerial(() => sharp(svg).jpeg({ quality: 92 }).toFile(file));
  return file;
}

function removeFiles(id) {
  for (const v of VARIANTS) {
    try { fs.unlinkSync(filePath(id, v)); } catch { /* schon weg */ }
  }
}

// Ebene eines Designs als PNG, mit denselben Schriften wie der Abzug gerendert (für die Vorschau in der Web-UI)
const overlayCache = new Map();
async function overlayPng(design, orientation, text) {
  const key = `${design}|${orientation}|${text}`;
  if (overlayCache.has(key)) return overlayCache.get(key);
  const png = await textSerial(() => sharp(Buffer.from(designs.overlaySvg(design, orientation, text))).resize({ width: Math.round(SIZES[orientation].w / 2) }).png({ compressionLevel: 9 }).toBuffer());
  if (overlayCache.size >= 120) overlayCache.clear();
  overlayCache.set(key, png);
  return png;
}

// Fotos, deren Abzug gerade neu erzeugt wird (damit zwei Änderungen sich nicht überschreiben)
const rendering = new Set();

module.exports = { textSerial, overlayPng, processUpload, renderPrint, printFile, normLayout, cropRect, filePath, removeFiles, testImage, VARIANTS, MAX_ZOOM, rendering };
