'use strict';
// Image processing: re-encode (removes all metadata incl. GPS), 10x15 print with banner in the chosen design, thumbnail.

const fs = require('fs');
const path = require('path');
require('./fonts'); // must come before sharp
const { serverLanguage } = require('./i18n');
const sharp = require('sharp');
const cfg = require('./config');
const designs = require('./designs');
const logo = require('./logo');

const PHOTO_DIR = path.join(cfg.dataDir, 'photos');
const { SIZES } = designs;
const PRINT_W = SIZES.quer.w;
const PRINT_H = SIZES.quer.h;
const MAX_ZOOM = 4;

// print = the print as shown and sent. druck = the same print, rotated by 90 degrees for portrait,
// because the printer always expects landscape paper. The variant names are part of file names and URLs.
const VARIANTS = ['orig', 'print', 'thumb', 'druck'];

function filePath(id, variant) {
  // Fixed length, anchored: runs in linear time.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (!/^[a-f0-9]{24}$/.test(id) || !VARIANTS.includes(variant)) throw new Error('invalid');
  return path.join(PHOTO_DIR, `${id}.${variant}.jpg`);
}

const escapeXml = designs.escapeXml;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);

// Check the print layout and bring it to allowed values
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

// Which part of the original ends up on the print? The web UI computes the same (frontend/js/layout.js).
// zoom 1 just fills the photo area, cx/cy is the center of the crop as a fraction of the original.
function cropRect(iw, ih, target, l) {
  const scale = Math.max(target.w / iw, target.h / ih) * l.zoom;
  const w = Math.min(iw, Math.max(1, Math.round(target.w / scale)));
  const h = Math.min(ih, Math.max(1, Math.round(target.h / scale)));
  const left = clamp(Math.round(l.cx * iw - w / 2), 0, iw - w);
  const top = clamp(Math.round(l.cy * ih - h / 2), 0, ih - h);
  return { left, top, width: w, height: h };
}

// Write to a side file first, then rename: whoever is printing or downloading never sees half a file.
let tmpNo = 0;
async function writeAtomic(file, write) {
  tmpNo += 1;
  const tmp = `${file}.${process.pid}.${Date.now()}.${tmpNo}.tmp`;
  try {
    await write(tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* did not exist */ }
    throw e;
  }
}
const writeJpeg = (pipeline, file, quality) => writeAtomic(file, (tmp) => pipeline.jpeg({ quality }).toFile(tmp));
const writeBuffer = (buf, file) => writeAtomic(file, (tmp) => fs.promises.writeFile(tmp, buf));

// Everything that renders text (SVG with text) runs one after another. The font stack under sharp
// (fontconfig, pango) does not reliably handle concurrent calls: the process crashed twice in CI
// because of it. Two uploads at the same moment could trigger it in production too.
let textChain = Promise.resolve();
function textSerial(fn) {
  const run = textChain.then(fn, fn);
  textChain = run.catch(() => {});
  return run;
}

// Design layer (banner, frame) at print size as PNG. Rendering the text is the slow and serial part,
// so it happens once per design, format and text; every upload after that only composites the finished layer.
const layerCache = new Map();
// Designs with a logo slot: the version of the own logo is part of the key, so a new logo shows up at once.
// theme = look whose logo to use (default: the active one)
const logoKey = (design, theme) => (designs.get(design) && designs.get(design).logo ? logo.version(theme) : '');
async function layerPng(design, orientation, text) {
  const key = `${design}|${orientation}|${text}|${logoKey(design)}`;
  if (layerCache.has(key)) return layerCache.get(key);
  const lg = logo.get();
  // The promise goes into the cache, so uploads arriving at the same moment wait for one render
  const png = textSerial(() => sharp(Buffer.from(designs.overlaySvg(design, orientation, text, lg))).png({ compressionLevel: 1 }).toBuffer());
  if (layerCache.size >= 24) layerCache.clear();
  layerCache.set(key, png);
  png.catch(() => { if (layerCache.get(key) === png) layerCache.delete(key); });
  return png;
}

// At most two photos are processed at the same time: enough to use two cores, without
// a burst of uploads holding many decoded photos in memory at once (small VMs, Raspberry Pi).
const MAX_RENDERS = 2;
let renders = 0;
const waiting = [];
async function limited(fn) {
  if (renders >= MAX_RENDERS) await new Promise((r) => waiting.push(r));
  else renders += 1;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next(); else renders -= 1;
  }
}

// Create the print, the thumbnail and (for portrait) the rotated printer file from the original.
// src (optional): the original as a buffer with its size, so a fresh upload is not read from disk again.
function renderPrint(id, layout, text, src) {
  return src ? renderNow(id, layout, text, src) : limited(() => renderNow(id, layout, text));
}
async function renderNow(id, layout, text, src) {
  const l = normLayout(layout);
  const d = designs.get(l.design);
  const size = SIZES[l.orientation];
  const target = d.rect(l.orientation);
  const input = src ? src.buffer : filePath(id, 'orig');
  const meta = src || await sharp(input).metadata();
  const photo = await sharp(input).extract(cropRect(meta.width, meta.height, target, l)).resize(target.w, target.h, { fit: 'fill' }).toBuffer();
  const layers = [{ input: photo, top: target.y, left: target.x }];
  if (d.svg(l.orientation, text)) layers.push({ input: await layerPng(l.design, l.orientation, text), top: 0, left: 0 });
  const print = await sharp({ create: { width: size.w, height: size.h, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 92 }).toBuffer();
  const druck = filePath(id, 'druck');
  const writes = await Promise.allSettled([
    writeBuffer(print, filePath(id, 'print')),
    writeJpeg(sharp(print).resize(480, 480, { fit: 'inside' }), filePath(id, 'thumb'), 78),
    l.orientation === 'hoch' ? writeJpeg(sharp(print).rotate(90), druck, 92) : fs.promises.unlink(druck).catch(() => { /* did not exist */ }),
  ]);
  const failed = writes.find((w) => w.status === 'rejected');
  if (failed) throw failed.reason;
  return l;
}

// This file goes to the printer: always 1872 x 1248
function printFile(id) {
  const druck = filePath(id, 'druck');
  return fs.existsSync(druck) ? druck : filePath(id, 'print');
}

// Process an upload. Throws on invalid images.
// layout.orientation may be missing: then the aspect ratio of the photo decides.
function processUpload(id, buffer, layout, text) {
  return limited(() => processNow(id, buffer, layout, text));
}
async function processNow(id, buffer, layout, text) {
  const img = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'error' });
  const meta = await img.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('Only JPEG, PNG or WebP allowed');
  // Re-encoding removes all metadata (EXIF, GPS, device name). rotate() applies the EXIF rotation first;
  // sharp writes no metadata without withMetadata().
  const { data, info } = await img.rotate().resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
  const orientation = designs.validOrientation(layout.orientation) ? layout.orientation : (info.height > info.width ? 'hoch' : 'quer');
  // Save the original and create the print at the same time, both from the buffer in memory
  // (allSettled: on an error, nothing is still writing when the caller removes the files)
  const [saved, rendered] = await Promise.allSettled([
    writeBuffer(data, filePath(id, 'orig')),
    renderPrint(id, { ...layout, orientation }, text, { buffer: data, width: info.width, height: info.height }),
  ]);
  if (saved.status === 'rejected') throw saved.reason;
  if (rendered.status === 'rejected') throw rendered.reason;
  return { width: info.width, height: info.height, layout: rendered.value };
}

async function testImage(text) {
  const file = path.join(PHOTO_DIR, 'testdruck.jpg');
  const svg = Buffer.from(
    `<svg width="${PRINT_W}" height="${PRINT_H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#fff"/>
      <rect x="40" y="40" width="${PRINT_W - 80}" height="${PRINT_H - 80}" fill="none" stroke="#C8336A" stroke-width="12"/>
      <text x="50%" y="45%" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="110" font-weight="bold" fill="#222">${serverLanguage() === 'de' ? 'Fotobox Testdruck' : 'Photobox test print'}</text>
      <text x="50%" y="60%" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="56" fill="#444">${escapeXml(text)}</text>
    </svg>`
  );
  await textSerial(() => sharp(svg).jpeg({ quality: 92 }).toFile(file));
  return file;
}

function removeFiles(id) {
  for (const v of VARIANTS) {
    try { fs.unlinkSync(filePath(id, v)); } catch { /* already gone */ }
  }
}

// Overlay of a design as PNG, rendered with the same fonts as the print (for the preview in the web UI)
const overlayCache = new Map();
async function overlayPng(design, orientation, text, theme) {
  const key = `${design}|${orientation}|${text}|${logoKey(design, theme)}`;
  if (overlayCache.has(key)) return overlayCache.get(key);
  const lg = logo.get(theme);
  const png = await textSerial(() => sharp(Buffer.from(designs.overlaySvg(design, orientation, text, lg))).resize({ width: Math.round(SIZES[orientation].w / 2) }).png({ compressionLevel: 9 }).toBuffer());
  if (overlayCache.size >= 120) overlayCache.clear();
  overlayCache.set(key, png);
  return png;
}

// Photos whose print is being re-rendered right now (so two changes do not overwrite each other)
const rendering = new Set();

module.exports = { textSerial, overlayPng, processUpload, renderPrint, printFile, normLayout, cropRect, filePath, removeFiles, testImage, VARIANTS, MAX_ZOOM, rendering };
