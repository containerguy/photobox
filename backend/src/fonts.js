'use strict';
// Fonts for the banners live in the repository (backend/fonts, free licenses, see backend/fonts/README.md).
// This file must be loaded before "sharp": it points fontconfig to the folder.

const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const FONT_DIR = path.join(__dirname, '..', 'fonts');
const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

function setup() {
  // A setting from outside is left alone
  if (process.env.FONTCONFIG_FILE) return process.env.FONTCONFIG_FILE;
  const dir = path.join(cfg.dataDir, 'fontconfig');
  const file = path.join(dir, 'fonts.conf');
  const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${esc(FONT_DIR)}</dir>
  <cachedir>${esc(path.join(dir, 'cache'))}</cachedir>
</fontconfig>
`;
  try {
    fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== xml) fs.writeFileSync(file, xml);
    process.env.FONTCONFIG_FILE = file;
  } catch (e) {
    console.error('Fonts: setup failed, using the system fonts.', e.message);
  }
  return process.env.FONTCONFIG_FILE || null;
}

module.exports = { FONT_DIR, configFile: setup() };
