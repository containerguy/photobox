'use strict';
// Passwörter verschlüsselt in der Datenbank ablegen (AES-256-GCM).
// Der Schlüssel wird aus dem Geheimnis der Installation (data/secret.key) und einem Zweck abgeleitet.
// Wer nur die Datenbank oder ein Backup davon hat, kann die Passwörter nicht lesen.

const crypto = require('crypto');
const cfg = require('./config');

const key = (purpose) => crypto.createHash('sha256').update(`${purpose}|${cfg.secret}`).digest();
const isSealed = (v) => typeof v === 'string' && /^v1\.[\w-]+\.[\w-]+\.[\w-]*$/.test(v);

function seal(plain, purpose) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(purpose), iv, { authTagLength: 16 });
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

function open(sealed, purpose) {
  try {
    const [v, iv, tag, body] = String(sealed || '').split('.');
    if (v !== 'v1') return '';
    const d = crypto.createDecipheriv('aes-256-gcm', key(purpose), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

module.exports = { seal, open, isSealed };
