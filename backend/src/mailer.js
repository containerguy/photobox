'use strict';
// Sending mail with a queue. Recipient addresses are deleted after sending,
// the log only shows them shortened.

const nodemailer = require('nodemailer');
const cfg = require('./config');
const settings = require('./settings');
const { db, now, newId, logEvent } = require('./db');
const { filePath } = require('./images');
const { maskEmail } = require('./security');
const partydate = require('./partydate');
const i18n = require('./i18n');

// Default subject and text per language. A subject or text set by the admin wins.
const DEFAULT_TEXT = {
  de: { subject: 'Dein Foto von der Party', text: 'Hallo!\n\nHier ist dein Foto aus der Fotobox.\n\nViel Spaß damit!' },
  en: { subject: 'Your photo from the party', text: 'Hi!\n\nHere is your photo from the photo box.\n\nEnjoy!' },
};
const TEST_TEXT = {
  de: { subject: 'Fotobox Testmail', text: 'Der Mailversand der Fotobox funktioniert.' },
  en: { subject: 'Photobox test mail', text: 'Sending mail from the Photobox works.' },
};
// Older installations stored the German default; it then counts as "not set"
const isDefault = (v, key) => !String(v || '').trim() || String(v) === DEFAULT_TEXT.de[key];
function mailText(m, lang) {
  const d = DEFAULT_TEXT[i18n.pick(lang)];
  return { subject: isDefault(m.subject, 'subject') ? d.subject : m.subject, text: isDefault(m.text, 'text') ? d.text : m.text };
}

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

function enqueue({ photoId, deviceId, recipients, lang }) {
  const id = newId(8);
  const masked = recipients.map(maskEmail).join(', ');
  db.prepare('INSERT INTO mails (id,photo_id,device_id,recipients,masked,status,created_at,lang) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, photoId, deviceId || null, JSON.stringify(recipients), masked, 'wartet', now(), i18n.pick(lang));
  setImmediate(tick);
  return { id, masked };
}

async function send(m, to, photoId, partyLabel, lang) {
  if (cfg.dryRun) {
    console.log('[dry run] Mail to', to.map(maskEmail).join(', '), 'photo', photoId);
    return;
  }
  const { subject, text } = mailText(m, lang);
  await transport(m).sendMail({
    from: m.from,
    to: m.from, // recipients individually in BCC so they don't see each other
    bcc: to,
    subject: partyLabel ? `${subject} (${partyLabel})` : subject,
    text, // fixed text, guests can't send their own content
    attachments: [{ filename: `photobox-${photoId.slice(0, 8)}.jpg`, path: filePath(photoId, 'print') }],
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
        db.prepare("UPDATE mails SET status = 'fehler', error = 'Photo deleted', recipients = NULL WHERE id = ?").run(row.id);
        continue;
      }
      try {
        await send(m, JSON.parse(row.recipients || '[]'), row.photo_id, p.name ? `${p.name}, ${partydate.dateLabel(p, p.created_at)}` : '', row.lang);
        db.prepare("UPDATE mails SET status = 'gesendet', sent_at = ?, recipients = NULL, error = NULL WHERE id = ?").run(now(), row.id);
        logEvent({ actor: 'System', action: 'mail_gesendet', photoId: row.photo_id, deviceId: row.device_id, detail: `to ${row.masked}` });
      } catch (e) {
        const attempts = row.attempts + 1;
        const give = attempts >= 10;
        db.prepare('UPDATE mails SET attempts = ?, next_try = ?, error = ?, status = ?, recipients = ? WHERE id = ?')
          .run(attempts, now() + Math.min(30, 2 ** attempts) * 60_000, e.message.slice(0, 300), give ? 'fehler' : 'wartet', give ? null : row.recipients, row.id);
        if (give) logEvent({ actor: 'System', action: 'mail_fehler', photoId: row.photo_id, deviceId: row.device_id, detail: e.message.slice(0, 200) });
      }
    }
  } catch (e) {
    console.error('Mail queue:', e.message);
  } finally {
    busy = false;
  }
}
setInterval(tick, 30_000).unref();

async function testMail(to, lang) {
  const m = settings.get('mail');
  if (cfg.dryRun) { console.log('[dry run] Test mail to', maskEmail(to)); return; }
  if (!m.host || !m.from) throw new Error('Enter the SMTP server and sender');
  const t = TEST_TEXT[i18n.pick(lang)];
  await transport(m).sendMail({ from: m.from, to, subject: t.subject, text: t.text });
}

// Notice to the admin (e.g. storage space). Returns true if the mail really went out.
async function sendNotice(subject, text) {
  const m = settings.get('mail');
  const to = settings.get('diskWarnMail') || m.from;
  if (!to) return false;
  if (cfg.dryRun) { console.log('[dry run] Notice mail to', maskEmail(to), '·', subject); return true; }
  if (!mailReady()) return false;
  await transport(m).sendMail({ from: m.from, to, subject, text });
  return true;
}

module.exports = { enqueue, tick, testMail, mailReady, sendNotice, mailText, DEFAULT_TEXT };
