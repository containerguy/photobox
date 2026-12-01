'use strict';
// First-use installer: a new installation asks once for the most important settings (#/setup).
// Protected by a one-time setup code that only appears in the server log, so only whoever runs the
// server can finish the setup, even if the address is already reachable from the internet.
// Existing installations (with photos, log entries or settings) count as set up.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, logEvent } = require('./db');

const CODE_FILE = path.join(cfg.dataDir, 'setup.code');

function isFresh() {
  const n = (sql) => db.prepare(sql).get().c;
  return n('SELECT COUNT(*) AS c FROM settings') === 0 && n('SELECT COUNT(*) AS c FROM photos') === 0 && n('SELECT COUNT(*) AS c FROM events') === 0;
}

const state = () => settings.get('setup') || {};
const pending = () => !state().done;

function markDone(how) {
  settings.setInternal('setup', { done: true, at: now(), how });
  try { fs.unlinkSync(CODE_FILE); } catch { /* already gone */ }
}

// Decide once at start: new installation or not. PHOTOBOX_SETUP=0 skips the installer (automated deployments).
(function init() {
  if (state().done !== undefined) return;
  if (process.env.PHOTOBOX_SETUP === '0') markDone('skipped');
  else if (!isFresh()) markDone('existing');
  else settings.setInternal('setup', { done: false });
})();

let announced = false;
// The code is created once and kept in the data folder until the setup is finished (survives restarts)
function code() {
  if (!pending()) return '';
  try {
    const c = fs.readFileSync(CODE_FILE, 'utf8').trim();
    if (/^[A-Z0-9]{12}$/.test(c)) return c;
  } catch { /* create below */ }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  const c = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  fs.writeFileSync(CODE_FILE, c, { mode: 0o600 });
  if (announced) console.log(`  Setup: new setup code ${c} (the file setup.code was missing).`);
  announced = true;
  return c;
}

function checkCode(input) {
  const want = code();
  const got = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!want || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

// Log line with the address of the installer
function banner() {
  if (!pending()) return '';
  const c = code();
  const local = `http://<this server>:${cfg.port}/#/setup?code=${c}`;
  if (!cfg.publicUrlSet) return `  Setup: not finished yet. Open ${local}\n         (or https://<your domain>/#/setup?code=${c} behind the reverse proxy). The code is only shown here.`;
  return `  Setup: not finished yet. Open ${cfg.publicUrl}/#/setup?code=${c}\n         (or ${local}). The code is only shown here.`;
}

module.exports = { pending, code, checkCode, markDone, banner, isFresh, logEvent };
