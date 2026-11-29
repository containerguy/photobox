'use strict';
// Mailversand mit Warteschlange. Empfängeradressen werden nach dem Versand gelöscht,
// im Protokoll stehen sie nur gekürzt.

const nodemailer = require('nodemailer');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, logEvent } = require('./db');
const { filePath } = require('./images');
const { maskEmail } = require('./security');
const partydate = require('./partydate');

function transport(m) {
  return nodemailer.createTransport({
    host: m.host,
    port: Number(m.port) || 587,
    secure: !!m.secure,
    auth: m.user ? { user: m.user, pass: m.pass } : undefined,
  });
}

function mailReady() {
  const m = settings.get('mail');
  return cfg.dryRun || !!(m.host && m.from);
}

function enqueue({ photoId, deviceId, recipients }) {
  const id = newId(8);
  const masked = recipients.map(maskEmail).join(', ');
  db.prepare('INSERT INTO mails (id,photo_id,device_id,recipients,masked,status,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, photoId, deviceId || null, JSON.stringify(recipients), masked, 'wartet', now());
  setImmediate(tick);
  return { id, masked };
}

async function send(m, to, photoId, partyLabel) {
  if (cfg.dryRun) {
    console.log('[Testmodus] Mail an', to.map(maskEmail).join(', '), 'Foto', photoId);
    return;
  }
  await transport(m).sendMail({
    from: m.from,
    to: m.from, // Empfänger einzeln in BCC, damit sie sich gegenseitig nicht sehen
    bcc: to,
    subject: partyLabel ? `${m.subject} (${partyLabel})` : m.subject,
    text: m.text, // fester Text, Gäste können keinen eigenen Inhalt mitschicken
    attachments: [{ filename: `fotobox-${photoId.slice(0, 8)}.jpg`, path: filePath(photoId, 'print') }],
  });
}

let busy = false;
async function tick() {
  if (busy || !mailReady()) return;
  busy = true;
  try {
    const m = settings.get('mail');
    const rows = db.prepare("SELECT * FROM mails WHERE status = 'wartet' AND next_try <= ? ORDER BY created_at LIMIT 10").all(now());
    for (const row of rows) {
      const p = db.prepare('SELECT p.id, p.created_at, pa.name, pa.date_label FROM photos p LEFT JOIN parties pa ON pa.id = p.party_id WHERE p.id = ? AND p.deleted = 0').get(row.photo_id);
      if (!p) {
        db.prepare("UPDATE mails SET status = 'fehler', error = 'Foto gelöscht', recipients = NULL WHERE id = ?").run(row.id);
        continue;
      }
      try {
        await send(m, JSON.parse(row.recipients || '[]'), row.photo_id, p.name ? `${p.name}, ${partydate.dateLabel(p, p.created_at)}` : '');
        db.prepare("UPDATE mails SET status = 'gesendet', sent_at = ?, recipients = NULL, error = NULL WHERE id = ?").run(now(), row.id);
        logEvent({ actor: 'System', action: 'mail_gesendet', photoId: row.photo_id, deviceId: row.device_id, detail: `an ${row.masked}` });
      } catch (e) {
        const attempts = row.attempts + 1;
        const give = attempts >= 10;
        db.prepare('UPDATE mails SET attempts = ?, next_try = ?, error = ?, status = ?, recipients = ? WHERE id = ?')
          .run(attempts, now() + Math.min(30, 2 ** attempts) * 60_000, e.message.slice(0, 300), give ? 'fehler' : 'wartet', give ? null : row.recipients, row.id);
        if (give) logEvent({ actor: 'System', action: 'mail_fehler', photoId: row.photo_id, deviceId: row.device_id, detail: e.message.slice(0, 200) });
      }
    }
  } catch (e) {
    console.error('Mailwarteschlange:', e.message);
  } finally {
    busy = false;
  }
}
setInterval(tick, 30_000).unref();

async function testMail(to) {
  const m = settings.get('mail');
  if (cfg.dryRun) { console.log('[Testmodus] Testmail an', maskEmail(to)); return; }
  if (!m.host || !m.from) throw new Error('SMTP-Server und Absender eintragen');
  await transport(m).sendMail({ from: m.from, to, subject: 'Fotobox Testmail', text: 'Der Mailversand der Fotobox funktioniert.' });
}

// Hinweis an den Admin (z. B. Speicherplatz). Gibt true zurück, wenn die Mail wirklich rausging.
async function sendNotice(subject, text) {
  const m = settings.get('mail');
  const to = settings.get('diskWarnMail') || m.from;
  if (!to) return false;
  if (cfg.dryRun) { console.log('[Testmodus] Hinweis-Mail an', maskEmail(to), '·', subject); return true; }
  if (!mailReady()) return false;
  await transport(m).sendMail({ from: m.from, to, subject, text });
  return true;
}

module.exports = { enqueue, tick, testMail, mailReady, sendNotice };
