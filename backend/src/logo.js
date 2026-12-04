'use strict';
// Own logo (for example of a club or a company), uploaded by the admin under Settings → Look.
// It appears in the header of the web UI and in the designs with a logo slot (designs.js, logo: true).
// The repository ships no logo: whoever has the rights to a logo uploads it on their own installation.
// The upload is re-encoded as PNG (removes metadata and anything that is not pixels), SVG is not accepted.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('./fonts'); // must come before sharp
const sharp = require('sharp');
const cfg = require('./config');

const FILE = path.join(cfg.dataDir, 'logo.png');
const MAX_SIDE = 800; // enough for the print (the logo is at most about 260 px high there)
const MAX_BYTES = 3 * 1024 * 1024;

let cached; // { png, version, uri, w, h } or null; undefined = not read yet
let generation = 0; // counts removals: an upload still being processed must not bring back a removed logo

function load() {
  if (cached !== undefined) return cached;
  try {
    const png = fs.readFileSync(FILE);
    cached = describe(png, readSize(png));
  } catch {
    cached = null;
  }
  return cached;
}

// Width and height straight from the PNG header (IHDR), so reading the logo needs no sharp call
function readSize(png) {
  if (png.length < 24 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Not a PNG');
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

function describe(png, { w, h }) {
  return {
    png,
    version: crypto.createHash('sha256').update(png).digest('hex').slice(0, 12),
    uri: 'data:image/png;base64,' + png.toString('base64'),
    w,
    h,
  };
}

// For the designs: the logo, or null without one
const get = () => load();
// For the web UI: short version string that changes with each new logo ('' = no logo)
const version = () => (load() ? load().version : '');

async function set(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('No image received (PNG, JPEG or WebP).');
  if (buffer.length > MAX_BYTES) throw new Error('The logo is too large (at most 3 MB).');
  const gen = generation;
  const img = sharp(buffer, { limitInputPixels: 40_000_000, failOn: 'error' });
  const meta = await img.metadata();
  if (!['png', 'jpeg', 'webp'].includes(meta.format)) throw new Error('Only PNG, JPEG or WebP allowed.');
  const { data, info } = await img.rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
  if (gen !== generation) throw new Error('The logo was removed in the meantime.');
  const tmp = `${FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, FILE);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* did not exist */ }
    throw e;
  }
  cached = describe(data, { w: info.width, h: info.height });
  return cached;
}

function remove() {
  generation += 1;
  try { fs.unlinkSync(FILE); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  cached = null;
}

module.exports = { get, version, set, remove, MAX_BYTES };
