'use strict';
// Aufbewahrung: altes Protokoll, erledigte Aufträge und alte Gäste-Geräte verschwinden, Laufendes bleibt.
// Außerdem: ein früher im Klartext gespeichertes SMTP-Passwort wird beim Start verschlüsselt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-aufbewahrung-'));
process.env.FOTOBOX_DATA_DIR = dir;
delete process.env.FOTOBOX_SMTP_PASS;
// Alte Installation nachstellen: Tabelle settings mit lesbarem Passwort, bevor die App startet
const oldPass = 'alt-' + crypto.randomBytes(9).toString('base64url');
const pre = new Database(path.join(dir, 'fotobox.db'));
pre.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
pre.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('mail', JSON.stringify({ host: 'smtp.example.org', pass: oldPass }));
pre.close();

const { db, now } = require('../src/db');
const settings = require('../src/settings');
const { purgeOld } = require('../src/retention');
const { purgeSessions } = require('../src/auth');

test('Altes SMTP-Passwort wird beim Start verschlüsselt und bleibt benutzbar', () => {
  const stored = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'mail'").get().value);
  assert.match(stored.pass, /^v1\./);
  assert.ok(!stored.pass.includes(oldPass));
  assert.strictEqual(settings.get('mail').pass, oldPass);
  assert.deepStrictEqual([settings.publicView().mail.pass, settings.publicView().mail.passSet], ['', true]);
  // Andere Mail-Einstellungen speichern lässt das Passwort stehen
  settings.update({ mail: { host: 'smtp2.example.org', pass: '' } });
  assert.strictEqual(settings.get('mail').pass, oldPass);
});

test('Ein Passwort aus der Umgebung landet nie in der Datenbank', () => {
  process.env.FOTOBOX_SMTP_PASS = 'umgebung-' + crypto.randomBytes(9).toString('base64url');
  try {
    settings.update({ mail: { from: 'foto@example.org' } });
    assert.strictEqual(settings.get('mail').pass, process.env.FOTOBOX_SMTP_PASS);
    const raw = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get().value;
    assert.ok(!raw.includes(process.env.FOTOBOX_SMTP_PASS));
  } finally { delete process.env.FOTOBOX_SMTP_PASS; }
  assert.strictEqual(settings.get('mail').pass, oldPass, 'das gespeicherte ist noch da');
});

test('Nach der Frist: Protokoll, erledigte Aufträge und alte Gäste-Geräte weg, alles Laufende bleibt', () => {
  const old = now() - 100 * 86400_000;
  const party = db.prepare('SELECT id FROM parties').get().id;
  const dev = db.prepare('INSERT INTO devices (id,token_hash,kind,name,party_id,created_at,last_seen) VALUES (?,?,?,?,?,?,?)');
  dev.run('alt', 'x', 'gast', 'Altes Handy', party, old, old);
  dev.run('neu', 'x', 'gast', 'Neues Handy', party, old, now());
  dev.run('box', 'x', 'box', 'Box 1', null, old, old);
  db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,created_at) VALUES (?,?,?,?,?,?)').run('f1', 1, party, 'alt', 'gast', old);
  const ev = db.prepare('INSERT INTO events (at,actor,action) VALUES (?,?,?)');
  ev.run(old, 'Altes Handy', 'hochgeladen');
  ev.run(now(), 'Neues Handy', 'hochgeladen');
  const job = db.prepare('INSERT INTO print_jobs (id,photo_id,requested_by,copies,status,created_at) VALUES (?,?,?,?,?,?)');
  job.run('j-alt', 'f1', 'x', 1, 'fertig', old);
  job.run('j-wartet', 'f1', 'x', 1, 'wartet', old);
  job.run('j-neu', 'f1', 'x', 1, 'fertig', now());
  db.prepare('INSERT INTO print_copies (job_id,no,status) VALUES (?,?,?), (?,?,?)').run('j-alt', 1, 'fertig', 'j-wartet', 1, 'wartet');
  const mail = db.prepare('INSERT INTO mails (id,photo_id,masked,status,created_at) VALUES (?,?,?,?,?)');
  mail.run('m-alt', 'f1', 'a***@example.org', 'gesendet', old);
  mail.run('m-wartet', 'f1', 'a***@example.org', 'wartet', old);
  db.prepare('INSERT INTO pairing_codes (code,expires_at,used) VALUES (?,?,1)').run('123456', old);

  assert.strictEqual(purgeOld(0), 0, '0 = nie');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM events').get().c, 2);
  assert.ok(purgeOld(90) >= 4);
  const ids = (t, col = 'id') => db.prepare(`SELECT ${col} AS k FROM ${t} ORDER BY 1`).all().map((r) => r.k);
  assert.deepStrictEqual(ids('devices'), ['box', 'neu']);
  assert.deepStrictEqual(ids('print_jobs'), ['j-neu', 'j-wartet']);
  assert.deepStrictEqual(ids('print_copies', 'job_id'), ['j-wartet']);
  assert.deepStrictEqual(ids('mails'), ['m-wartet']);
  assert.deepStrictEqual(ids('events', 'actor'), ['Neues Handy']);
  assert.deepStrictEqual(ids('pairing_codes', 'code'), []);
  // Das Foto bleibt (eigene Frist), es gehört nur keinem Gerät mehr
  assert.strictEqual(db.prepare("SELECT device_id FROM photos WHERE id = 'f1'").get().device_id, null);
});

test('Geräte aus einer Anmeldung verschwinden mit der Anmeldung', () => {
  const ses = db.prepare('INSERT INTO sessions (id_hash,user,name,role,created_at,expires_at) VALUES (?,?,?,?,?,?)');
  ses.run('s-aktiv', 'a', 'A', 'admin', now(), now() + 60_000);
  ses.run('s-alt', 'b', 'B', 'helfer', now(), now() - 1);
  const dev = db.prepare('INSERT INTO devices (id,token_hash,kind,name,created_at,last_seen,staff_sid) VALUES (?,?,?,?,?,?,?)');
  dev.run('d-aktiv', 'x', 'gast', 'A', now(), now(), 's-aktiv');
  dev.run('d-alt', 'x', 'box', 'B', now(), now(), 's-alt');
  assert.strictEqual(purgeSessions(), 1);
  assert.deepStrictEqual(db.prepare('SELECT id FROM devices WHERE staff_sid IS NOT NULL').all().map((r) => r.id), ['d-aktiv']);
});
