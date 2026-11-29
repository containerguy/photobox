'use strict';
// SQLite-Datenbank (eine Datei: data/fotobox.db). Backup = Datei kopieren.

const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const cfg = require('./config');

const db = new Database(path.join(cfg.dataDir, 'fotobox.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  date_label TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  starts_at INTEGER,
  ends_at INTEGER,
  guest_open INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gast','box')),
  name TEXT NOT NULL,
  user_agent TEXT,
  party_id TEXT REFERENCES parties(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  last_ip TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  prints_used INTEGER NOT NULL DEFAULT 0,
  mails_used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  no INTEGER NOT NULL,
  party_id TEXT REFERENCES parties(id) ON DELETE SET NULL,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  ip TEXT,
  width INTEGER,
  height INTEGER,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS photos_party ON photos(party_id, created_at);
CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL,
  device_id TEXT,
  requested_by TEXT NOT NULL,
  copies INTEGER NOT NULL,
  status TEXT NOT NULL,
  printer TEXT,
  cups_job TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS print_jobs_status ON print_jobs(status, created_at);
CREATE TABLE IF NOT EXISTS print_copies (
  job_id TEXT NOT NULL,
  no INTEGER NOT NULL,
  status TEXT NOT NULL,
  send_name TEXT,
  printer_job TEXT,
  sent_at INTEGER,
  done_at INTEGER,
  PRIMARY KEY (job_id, no)
);
CREATE TABLE IF NOT EXISTS mails (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  device_id TEXT,
  recipients TEXT,
  masked TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE TABLE IF NOT EXISTS cloud_uploads (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  remote_path TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  party_id TEXT,
  device_id TEXT,
  actor TEXT NOT NULL,
  ip TEXT,
  action TEXT NOT NULL,
  photo_id TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pairing_codes (
  code TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Spalten, die später dazugekommen sind (bestehende Datenbanken behalten ihre Daten)
const photoCols = db.prepare("SELECT name FROM pragma_table_info('photos')").all().map((c) => c.name);
const MIGRATIONS = {
  design: 'ALTER TABLE photos ADD COLUMN design TEXT',
  orientation: 'ALTER TABLE photos ADD COLUMN orientation TEXT',
  crop_cx: 'ALTER TABLE photos ADD COLUMN crop_cx REAL',
  crop_cy: 'ALTER TABLE photos ADD COLUMN crop_cy REAL',
  crop_zoom: 'ALTER TABLE photos ADD COLUMN crop_zoom REAL',
  layout_v: 'ALTER TABLE photos ADD COLUMN layout_v INTEGER NOT NULL DEFAULT 0',
  banner_mode: 'ALTER TABLE photos ADD COLUMN banner_mode TEXT',
};
for (const [col, sql] of Object.entries(MIGRATIONS)) if (!photoCols.includes(col)) db.exec(sql);
// Name, den ein Gast sich selbst gegeben hat (freiwillig). Der Gerätename bleibt daneben erhalten.
const deviceCols = db.prepare("SELECT name FROM pragma_table_info('devices')").all().map((c) => c.name);
if (!deviceCols.includes('nick')) db.exec('ALTER TABLE devices ADD COLUMN nick TEXT');
// Gerät, das ein angemeldeter Admin oder Helfer ohne Code bekommen hat. Es gilt nur zusammen mit genau dieser Anmeldung.
if (!deviceCols.includes('staff_sid')) db.exec('ALTER TABLE devices ADD COLUMN staff_sid TEXT');

// Vorname aus der Anmeldung, für die Gästeseite der Angemeldeten
const sessionCols = db.prepare("SELECT name FROM pragma_table_info('sessions')").all().map((c) => c.name);
if (!sessionCols.includes('given')) db.exec('ALTER TABLE sessions ADD COLUMN given TEXT');

const now = () => Date.now();
const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Party-Code: gut lesbar, ohne verwechselbare Zeichen (0/O, 1/I)
function newPartyCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(6);
  let s = '';
  for (let i = 0; i < 6; i++) s += abc[b[i] % abc.length];
  return s.slice(0, 3) + '-' + s.slice(3);
}

function activeParty() {
  return db.prepare('SELECT * FROM parties WHERE active = 1 ORDER BY created_at DESC LIMIT 1').get() || null;
}

function ensureParty() {
  if (activeParty()) return;
  // Leeres Datum = automatisch das aktuelle Datum (siehe partydate.js)
  db.prepare('INSERT INTO parties (id,name,date_label,code,guest_open,active,created_at) VALUES (?,?,?,?,1,1,?)')
    .run(newId(8), 'Party', '', newPartyCode(), now());
}
ensureParty();

// Ereignis ins Protokoll schreiben
function logEvent({ partyId = null, deviceId = null, actor, ip = null, action, photoId = null, detail = null }) {
  db.prepare('INSERT INTO events (at,party_id,device_id,actor,ip,action,photo_id,detail) VALUES (?,?,?,?,?,?,?,?)')
    .run(now(), partyId, deviceId, actor, ip, action, photoId, detail);
}

module.exports = { db, now, newId, sha256, newPartyCode, activeParty, logEvent };
