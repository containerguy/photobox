'use strict';
// Bildverarbeitung: neu kodieren (entfernt alle Metadaten inkl. GPS), Druckversion 10x15 mit Partyleiste, Vorschaubild.

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const cfg = require('./config');

const PHOTO_DIR = path.join(cfg.dataDir, 'photos');
// Postkarte 100 x 148 mm bei 300 dpi. Genau diese Größe erwartet der SELPHY für randlosen Druck.
const PRINT_W = 1872;
const PRINT_H = 1248;
const BAND_H = 136;

const VARIANTS = ['orig', 'print', 'thumb'];

function filePath(id, variant) {
  // Feste Länge, verankert: läuft in linearer Zeit.
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (!/^[a-f0-9]{24}$/.test(id) || !VARIANTS.includes(variant)) throw new Error('ungültig');
  return path.join(PHOTO_DIR, `${id}.${variant}.jpg`);
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

async function renderPrint(origFile, dstFile, { overlay, text }) {
  const photoH = overlay ? PRINT_H - BAND_H : PRINT_H;
  const photo = await sharp(origFile).resize(PRINT_W, photoH, { fit: 'cover', position: 'attention' }).toBuffer();
  const layers = [{ input: photo, top: 0, left: 0 }];
  if (overlay) {
    const band = Buffer.from(
      `<svg width="${PRINT_W}" height="${BAND_H}" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#ffffff"/>
        <text x="50%" y="58%" text-anchor="middle" dominant-baseline="middle"
              font-family="DejaVu Sans, Arial, sans-serif" font-size="66" font-weight="bold" fill="#222">${escapeXml(text)}</text>
      </svg>`
    );
    layers.push({ input: band, top: photoH, left: 0 });
  }
  await sharp({ create: { width: PRINT_W, height: PRINT_H, channels: 3, background: '#ffffff' } })
    .composite(layers)
    .jpeg({ quality: 92 })
    .toFile(dstFile);
}

// Upload verarbeiten. Wirft bei ungültigen Bildern.
async function processUpload(id, buffer, { overlay, text }) {
  const img = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'error' });
  const meta = await img.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('Nur JPEG, PNG oder WebP erlaubt');
  const orig = filePath(id, 'orig');
  // rotate() wendet die EXIF-Drehung an; sharp schreibt ohne withMetadata() keine Metadaten mit
  const info = await img.rotate().resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(orig);
  await renderPrint(orig, filePath(id, 'print'), { overlay, text });
  await sharp(filePath(id, 'print')).resize(480).jpeg({ quality: 78 }).toFile(filePath(id, 'thumb'));
  return { width: info.width, height: info.height };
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
  await sharp(svg).jpeg({ quality: 92 }).toFile(file);
  return file;
}

function removeFiles(id) {
  for (const v of VARIANTS) {
    try { fs.unlinkSync(filePath(id, v)); } catch { /* schon weg */ }
  }
}

module.exports = { processUpload, renderPrint, filePath, removeFiles, testImage, VARIANTS };
