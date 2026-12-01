'use strict';
// SQLite database (one file: data/photobox.db). Backup = copy the file.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const cfg = require('./config');

// Installations from before the rename have data/fotobox.db; it is used as long as it exists.
const legacyFile = path.join(cfg.dataDir, 'fotobox.db');
const dbFile = !fs.existsSync(path.join(cfg.dataDir, 'photobox.db')) && fs.existsSync(legacyFile) ? legacyFile : path.join(cfg.dataDir, 'photobox.db');
const db = new Database(dbFile);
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

// Columns added later (existing databases keep their data)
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
// Name a guest gave themselves (optional). The device name is kept alongside.
const deviceCols = db.prepare("SELECT name FROM pragma_table_info('devices')").all().map((c) => c.name);
if (!deviceCols.includes('nick')) db.exec('ALTER TABLE devices ADD COLUMN nick TEXT');
// Device a signed-in admin or helper got without a code. It is only valid together with exactly this sign-in.
if (!deviceCols.includes('staff_sid')) db.exec('ALTER TABLE devices ADD COLUMN staff_sid TEXT');

// First name from the sign-in, for the guest page of signed-in users
const sessionCols = db.prepare("SELECT name FROM pragma_table_info('sessions')").all().map((c) => c.name);
if (!sessionCols.includes('given')) db.exec('ALTER TABLE sessions ADD COLUMN given TEXT');

// Language of a queued mail (subject and text in the guest's language)
const mailCols = db.prepare('PRAGMA table_info(mails)').all().map((c) => c.name);
if (!mailCols.includes('lang')) db.exec('ALTER TABLE mails ADD COLUMN lang TEXT');

// Prints made past the box (e.g. straight from a phone), entered by hand, count in the party statistics
const partyCols = db.prepare("SELECT name FROM pragma_table_info('parties')").all().map((c) => c.name);
if (!partyCols.includes('extra_prints')) db.exec('ALTER TABLE parties ADD COLUMN extra_prints INTEGER NOT NULL DEFAULT 0');

const now = () => Date.now();
const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Party code: easy to read, without characters that are easily confused (0/O, 1/I)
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
  // Empty date = automatically today's date (see partydate.js)
  db.prepare('INSERT INTO parties (id,name,date_label,code,guest_open,active,created_at) VALUES (?,?,?,?,1,1,?)')
    .run(newId(8), 'Party', '', newPartyCode(), now());
}
ensureParty();

// Write an event to the log
function logEvent({ partyId = null, deviceId = null, actor, ip = null, action, photoId = null, detail = null }) {
  db.prepare('INSERT INTO events (at,party_id,device_id,actor,ip,action,photo_id,detail) VALUES (?,?,?,?,?,?,?,?)')
    .run(now(), partyId, deviceId, actor, ip, action, photoId, detail);
}

module.exports = { db, now, newId, sha256, newPartyCode, activeParty, logEvent };
