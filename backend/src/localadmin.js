'use strict';
// Local admin ("emergency admin"): sign-in with a password, only from the home network (PHOTOBOX_LAN_NETWORKS).
// The password hash comes from PHOTOBOX_EMERGENCY_HASH / config.json (fixed) or was set in the installer or admin UI.

const crypto = require('crypto');
const cfg = require('./config');
const settings = require('./settings');

const MIN_LENGTH = 10;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const want = Buffer.from(keyHex, 'hex');
  if (want.length !== 32) return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(key, want);
}

const fixed = () => !!(cfg.emergencyAdmin.enabled && cfg.emergencyAdmin.passwordHash);
function hash() {
  if (fixed()) return cfg.emergencyAdmin.passwordHash;
  const s = settings.get('localAdmin') || {};
  return typeof s.hash === 'string' ? s.hash : '';
}
const enabled = () => !!hash();

const FIXED_MSG = 'The password is set via PHOTOBOX_EMERGENCY_HASH and can only be changed there.';
function setPassword(pw) {
  if (fixed()) throw new Error(FIXED_MSG);
  const p = String(pw || '');
  if (p.length < MIN_LENGTH) throw new Error(`The password needs at least ${MIN_LENGTH} characters.`);
  if (p.length > 200) throw new Error('The password is too long.');
  settings.setInternal('localAdmin', { hash: hashPassword(p) });
}
function clear() {
  if (fixed()) throw new Error(FIXED_MSG);
  settings.setInternal('localAdmin', {});
}
const view = () => ({ enabled: enabled(), fixed: fixed(), minLength: MIN_LENGTH });

module.exports = { hash, enabled, fixed, setPassword, clear, view, hashPassword, verifyPassword, MIN_LENGTH };
