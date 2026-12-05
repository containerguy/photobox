'use strict';
// Own logo (for example of a club or a company), uploaded by the admin under Settings → Look.
// Each look (UI theme) has its own logo, so switching the look also switches the logo.
// It appears in the header of the web UI and in the designs with a logo slot (designs.js, logo: true).
// The repository ships no logo: whoever has the rights to a logo uploads it on their own installation.
// The upload is re-encoded as PNG (removes metadata and anything that is not pixels), SVG is not accepted.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('./fonts'); // must come before sharp
const sharp = require('sharp');
const cfg = require('./config');
const settings = require('./settings');

const DIR = path.join(cfg.dataDir, 'logos'); // one file per look: logos/<theme>.png
const OLD_FILE = path.join(cfg.dataDir, 'logo.png'); // up to 2.1: one logo for all looks
const MAX_SIDE = 800; // enough for the print (the logo is at most about 260 px high there)
const MAX_BYTES = 3 * 1024 * 1024;

const cached = new Map(); // theme -> { png, version, uri, w, h } or null
const generation = new Map(); // theme -> number of removals: an upload still being processed must not bring back a removed logo

const active = () => settings.uiView().theme;
// Only known looks, anything else is the active one
const themeOf = (theme) => (settings.UI_THEMES.includes(theme) ? theme : active());
const fileOf = (theme) => path.join(DIR, `${theme}.png`);

// Installations from before 2.2 have one logo for everything: it becomes the logo of the look that is active now
let migrated = false;
function migrate() {
  if (migrated) return;
  try {
    if (fs.existsSync(OLD_FILE)) {
      fs.mkdirSync(DIR, { recursive: true });
      const target = fileOf(active());
      if (!fs.existsSync(target)) fs.renameSync(OLD_FILE, target);
    }
    migrated = true;
  } catch (e) {
    console.error('Logo: moving logo.png to logos/ failed:', e.message); // tried again next time
  }
}

function load(theme) {
  migrate();
  if (cached.has(theme)) return cached.get(theme);
  let l = null;
  try {
    const png = fs.readFileSync(fileOf(theme));
    l = describe(png, readSize(png));
  } catch { /* no logo for this look */ }
  cached.set(theme, l);
  return l;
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

// For the designs: the logo of a look (default: the active one), or null without one
const get = (theme) => load(themeOf(theme));
// For the web UI: short version string that changes with each new logo ('' = no logo)
const version = (theme) => (get(theme) ? get(theme).version : '');
// Versions of all looks, for the settings page
const versions = () => Object.fromEntries(settings.UI_THEMES.map((t) => [t, version(t)]));

async function set(buffer, theme) {
  theme = themeOf(theme);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('No image received (PNG, JPEG or WebP).');
  if (buffer.length > MAX_BYTES) throw new Error('The logo is too large (at most 3 MB).');
  migrate();
  const gen = generation.get(theme) || 0;
  const img = sharp(buffer, { limitInputPixels: 40_000_000, failOn: 'error' });
  const meta = await img.metadata();
  if (!['png', 'jpeg', 'webp'].includes(meta.format)) throw new Error('Only PNG, JPEG or WebP allowed.');
  const { data, info } = await img.rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
  if (gen !== (generation.get(theme) || 0)) throw new Error('The logo was removed in the meantime.');
  fs.mkdirSync(DIR, { recursive: true });
  const file = fileOf(theme);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* did not exist */ }
    throw e;
  }
  const l = describe(data, { w: info.width, h: info.height });
  cached.set(theme, l);
  return l;
}

function remove(theme) {
  theme = themeOf(theme);
  migrate();
  generation.set(theme, (generation.get(theme) || 0) + 1);
  try { fs.unlinkSync(fileOf(theme)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  cached.set(theme, null);
}

module.exports = { get, version, versions, set, remove, themeOf, MAX_BYTES };
