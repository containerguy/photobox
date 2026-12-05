'use strict';
// Admin API. Role "admin" may do everything, role "helfer" (helper) only the overview, viewing and reprinting photos.

const express = require('express');
const QRCode = require('qrcode');
const { writeZip } = require('../zip');
const cfg = require('../config');
const settings = require('../settings');
const { db, now, newPartyCode, newId, activeParty, logEvent } = require('../db');
const { requireRole, partyOpen, cleanNick } = require('../auth');
const { validEmail, signedFileUrl } = require('../security');
const disk = require('../disk');
const nextcloud = require('../nextcloud');
const s3 = require('../s3');
const backup = require('../backup');
const legal = require('../legal');
const images = require('../images');
const logo = require('../logo');
const printing = require('../printing');
const printers = require('../printers');
const mailer = require('../mailer');
const features = require('../features');
const oidcSettings = require('../oidcsettings');
const localAdmin = require('../localadmin');
const { oidcTest } = require('../auth');

const r = express.Router();
const staff = requireRole('admin', 'helfer');
const admin = requireRole('admin');
const who = (req) => req.user.name;
const isAdmin = (req) => req.user.role === 'admin';
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));

const thumb = (id, v = 0) => `/api/v1/files/${id}/thumb?v=${v || 0}`;

function partyView(p) {
  if (!p) return null;
  return {
    id: p.id, name: p.name, dateLabel: partydate.dateLabel(p), dateFixed: p.date_label || '', dateAuto: partydate.isAuto(p), code: p.code, startsAt: p.starts_at, endsAt: p.ends_at,
    guestOpen: !!p.guest_open, active: !!p.active, open: partyOpen(p), createdAt: p.created_at,
    joinUrl: `${cfg.publicUrl}/#/p/${p.code.replace('-', '')}`,
  };
}

function jobView(j) {
  const ph = db.prepare('SELECT no FROM photos WHERE id = ?').get(j.photo_id);
  return {
    id: j.id, photoId: j.photo_id, photoNo: ph ? ph.no : null, thumbUrl: ph ? thumb(j.photo_id) : null,
    copies: j.copies, status: j.status, requestedBy: j.requested_by, printer: j.printer, error: j.error,
    createdAt: j.created_at, finishedAt: j.finished_at, position: printing.position(j.id),
  };
}

// ---------- Overview ----------
r.get('/me', staff, (req, res) => res.json({ name: req.user.name, user: req.user.user, role: req.user.role }));

r.get('/stats', staff, wrap(async (req, res) => {
  const p = activeParty();
  const pid = p ? p.id : '';
  const photos = db.prepare("SELECT COUNT(*) AS total, SUM(source='box') AS box, SUM(source='gast') AS gast FROM photos WHERE party_id = ? AND deleted = 0").get(pid);
  const prints = db.prepare("SELECT COALESCE(SUM(j.copies),0) AS c FROM print_jobs j JOIN photos ph ON ph.id = j.photo_id WHERE ph.party_id = ? AND j.status = 'fertig'").get(pid).c + (p ? p.extra_prints || 0 : 0);
  const mails = db.prepare("SELECT SUM(m.status='gesendet') AS sent, SUM(m.status='wartet') AS queued, SUM(m.status='fehler') AS failed FROM mails m JOIN photos ph ON ph.id = m.photo_id WHERE ph.party_id = ?").get(pid);
  const devices = db.prepare("SELECT SUM(kind='box') AS box, SUM(kind='gast') AS gast FROM devices WHERE last_seen > ? AND (party_id = ? OR kind = 'box')").get(now() - 3600_000, pid);
  const rejected = db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 'abgewiesen' AND at > ?").get(p ? p.created_at : 0).c;
  const queue = db.prepare("SELECT * FROM print_jobs WHERE status IN ('freigabe','wartet','druckt') ORDER BY created_at").all().map(jobView);
  // Only the admin sees IP addresses, not the helpers
  const activity = db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 8').all().map((e) => (isAdmin(req) ? e : { ...e, ip: null }));
  const latest = db.prepare('SELECT id, no FROM photos WHERE party_id = ? AND deleted = 0 ORDER BY created_at DESC LIMIT 6').all(pid).map((x) => ({ ...x, thumbUrl: thumb(x.id) }));
  let plist = [];
  try { plist = await printing.listPrinters(); } catch { /* CUPS not reachable */ }
  const s = settings.getAll();
  const active = (printing.MODE === 'ipp' ? null : plist.find((x) => x.name === s.activePrinter)) || plist.find((x) => x.isDefault) || null;
  res.json({
    party: partyView(p),
    counts: { photos: photos.total || 0, photosBox: photos.box || 0, photosGast: photos.gast || 0, prints, mailsSent: mails.sent || 0, mailsQueued: mails.queued || 0, mailsFailed: mails.failed || 0, devicesBox: devices.box || 0, devicesGast: devices.gast || 0, rejected },
    printer: active ? { ...active, paused: s.printingPaused } : { name: null, paused: s.printingPaused },
    printerStatus: printing.status(), supplies: printing.supplies(), disk: disk.status(), nextcloud: backup.status(),
    queue, activity, latest,
  });
}));

// ---------- Parties ----------
r.get('/parties', admin, (req, res) => {
  res.json(db.prepare('SELECT * FROM parties ORDER BY created_at DESC').all().map((p) => ({
    ...partyView(p),
    photos: db.prepare('SELECT COUNT(*) AS c FROM photos WHERE party_id = ? AND deleted = 0').get(p.id).c,
  })));
});

r.post('/parties', admin, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  const dateLabel = String(req.body.dateLabel || '').trim().slice(0, 30);
  // Without a date, today's date applies automatically
  if (!name) return res.status(400).json({ error: 'Please enter a name' });
  const id = newId(8);
  db.transaction(() => {
    db.prepare('UPDATE parties SET active = 0').run();
    db.prepare('INSERT INTO parties (id,name,date_label,code,guest_open,active,created_at) VALUES (?,?,?,?,1,1,?)').run(id, name, dateLabel, newPartyCode(), now());
  })();
  logEvent({ partyId: id, actor: who(req), ip: req.ip, action: 'party', detail: `New party "${name}" created` });
  res.json(partyView(db.prepare('SELECT * FROM parties WHERE id = ?').get(id)));
});

r.patch('/parties/:id', admin, (req, res) => {
  const p = db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Party not found' });
  const b = req.body || {};
  const ts = (v) => (v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : undefined);
  const upd = {
    name: b.name !== undefined ? String(b.name).trim().slice(0, 60) || p.name : p.name,
    date_label: b.dateLabel !== undefined ? String(b.dateLabel).trim().slice(0, 30) : p.date_label,
    starts_at: b.startsAt !== undefined && ts(b.startsAt) !== undefined ? ts(b.startsAt) : p.starts_at,
    ends_at: b.endsAt !== undefined && ts(b.endsAt) !== undefined ? ts(b.endsAt) : p.ends_at,
    guest_open: b.guestOpen !== undefined ? (b.guestOpen ? 1 : 0) : p.guest_open,
  };
  db.transaction(() => {
    if (b.active) db.prepare('UPDATE parties SET active = 0').run();
    db.prepare('UPDATE parties SET name=?, date_label=?, starts_at=?, ends_at=?, guest_open=?, active=? WHERE id=?')
      .run(upd.name, upd.date_label, upd.starts_at, upd.ends_at, upd.guest_open, b.active ? 1 : p.active, p.id);
  })();
  const detail = b.guestOpen === false ? 'Guest access locked' : b.guestOpen === true ? 'Guest access opened' : b.active ? 'Party activated' : 'Party changed';
  logEvent({ partyId: p.id, actor: who(req), ip: req.ip, action: 'party', detail });
  res.json(partyView(db.prepare('SELECT * FROM parties WHERE id = ?').get(p.id)));
});

r.post('/parties/:id/rotate-code', admin, (req, res) => {
  const code = newPartyCode();
  const c = db.prepare('UPDATE parties SET code = ? WHERE id = ?').run(code, req.params.id).changes;
  if (!c) return res.status(404).json({ error: 'Party not found' });
  logEvent({ partyId: req.params.id, actor: who(req), ip: req.ip, action: 'party', detail: 'New party code created, old QR codes invalid' });
  res.json(partyView(db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id)));
});

// Fixed code: valid permanently and always leads to the active party. The code is created when first switched on.
function newFixedCode() {
  for (;;) {
    const code = newPartyCode();
    if (!db.prepare('SELECT 1 FROM parties WHERE code = ?').get(code)) { settings.setInternal('fixedCode', code); return code; }
  }
}
async function fixedView(withQr) {
  const s = settings.getAll();
  if (!s.fixedCodeEnabled) return { enabled: false };
  const code = s.fixedCode || newFixedCode();
  const joinUrl = `${cfg.publicUrl}/#/p/${code.replace('-', '')}`;
  return { enabled: true, code, joinUrl, qr: withQr ? await QRCode.toDataURL(joinUrl, { width: 600, margin: 1 }) : undefined };
}
r.put('/fixed-code', admin, wrap(async (req, res) => {
  const enabled = !!req.body.enabled;
  settings.update({ fixedCodeEnabled: enabled });
  logEvent({ actor: who(req), ip: req.ip, action: 'party', detail: enabled ? 'Fixed code switched on' : 'Fixed code switched off' });
  res.json(await fixedView(true));
}));
r.post('/fixed-code/rotate', admin, wrap(async (req, res) => {
  newFixedCode();
  logEvent({ actor: who(req), ip: req.ip, action: 'party', detail: 'New fixed code created' });
  res.json(await fixedView(true));
}));

// QR poster
r.get('/parties/:id/poster', admin, wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Party not found' });
  const w = settings.get('wifi');
  const esc = (s) => String(s).replace(/([\\;,:"])/g, '\\$1');
  const view = partyView(p);
  res.json({
    party: view,
    ssid: w.ssid,
    wifiQr: w.ssid ? await QRCode.toDataURL(`WIFI:T:${w.security || 'WPA'};S:${esc(w.ssid)};P:${esc(w.password)};;`, { width: 600, margin: 1 }) : null,
    appQr: await QRCode.toDataURL(view.joinUrl, { width: 600, margin: 1 }),
    fixed: await fixedView(true),
  });
}));

// ---------- Photos ----------
r.get('/photos', staff, (req, res) => {
  const where = ['p.deleted = 0'];
  const args = [];
  const party = req.query.party === 'all' ? null : req.query.party || (activeParty() || {}).id;
  if (party) { where.push('p.party_id = ?'); args.push(party); }
  const base = where.join(' AND ');
  const counts = db.prepare(`SELECT COUNT(*) AS alle, SUM(p.source='box') AS box, SUM(p.source='gast') AS gast,
      SUM(EXISTS(SELECT 1 FROM print_jobs j WHERE j.photo_id = p.id AND j.status = 'fertig')) AS gedruckt,
      SUM(EXISTS(SELECT 1 FROM mails m WHERE m.photo_id = p.id)) AS mail
    FROM photos p WHERE ${base}`).get(...args);
  if (req.query.filter === 'box' || req.query.filter === 'gast') { where.push('p.source = ?'); args.push(req.query.filter); }
  if (req.query.filter === 'gedruckt') where.push("EXISTS(SELECT 1 FROM print_jobs j WHERE j.photo_id = p.id AND j.status = 'fertig')");
  if (req.query.filter === 'mail') where.push('EXISTS(SELECT 1 FROM mails m WHERE m.photo_id = p.id)');
  const limit = Math.min(200, parseInt(req.query.limit, 10) || 60);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const rows = db.prepare(`SELECT p.*, d.name AS device_name, d.nick AS device_nick,
      (SELECT COALESCE(SUM(copies),0) FROM print_jobs j WHERE j.photo_id = p.id AND j.status = 'fertig') AS printed,
      (SELECT COUNT(*) FROM mails m WHERE m.photo_id = p.id) AS mailed
    FROM photos p LEFT JOIN devices d ON d.id = p.device_id WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  res.json({
    counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v || 0])),
    items: rows.map((p) => ({ id: p.id, no: p.no, source: p.source, deviceName: p.device_nick ? `${p.device_nick} (${p.device_name})` : p.device_name, createdAt: p.created_at, printed: p.printed, mailed: p.mailed, thumbUrl: thumb(p.id, p.layout_v) })),
  });
});

r.get('/photos/:id', staff, (req, res) => {
  const p = db.prepare('SELECT p.*, d.name AS device_name, d.nick AS device_nick, d.user_agent FROM photos p LEFT JOIN devices d ON d.id = p.device_id WHERE p.id = ? AND p.deleted = 0').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  res.json({
    id: p.id, no: p.no, source: p.source, deviceName: p.device_nick ? `${p.device_nick} (${p.device_name})` : p.device_name, userAgent: isAdmin(req) ? p.user_agent : null, ip: isAdmin(req) ? p.ip : null,
    width: p.width, height: p.height, createdAt: p.created_at,
    printUrl: `/api/v1/files/${p.id}/print?v=${p.layout_v || 0}`,
    downloadUrl: `/api/v1/files/${p.id}/orig?dl=1`,
    printDownloadUrl: `/api/v1/files/${p.id}/print?dl=1&v=${p.layout_v || 0}`,
    // For "change banner": current crop, original and all designs (also those guests may not choose)
    layout: images.normLayout({ design: p.design, orientation: p.orientation, cx: p.crop_cx, cy: p.crop_cy, zoom: p.crop_zoom, text: p.banner_mode }),
    sourceUrl: signedFileUrl(p.id, 'orig'),
    editor: { designs: designs.DESIGNS.map(designs.describe), defaultDesign: 'klassisch', orientation: 'wahl', defaultOrientation: 'quer', text: { default: 'party', choice: true }, sizes: designs.SIZES, maxZoom: images.MAX_ZOOM },
    events: db.prepare('SELECT at, actor, action, detail FROM events WHERE photo_id = ? ORDER BY id').all(p.id),
  });
});

// Change or remove the banner of a saved photo afterwards (design "ohne" = none).
// The original is kept without banner and the print is created again from it. Reprint, mail and download then use the new version.
r.patch('/photos/:id/layout', admin, wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(String(req.params.id));
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  if (images.rendering.has(p.id)) return res.status(409).json({ error: 'The print is being created again right now. Please wait a moment.' });
  const b = req.body || {};
  const cur = images.normLayout({ design: p.design, orientation: p.orientation, cx: p.crop_cx, cy: p.crop_cy, zoom: p.crop_zoom, text: p.banner_mode });
  // Only fixed values from designs.js: anything else falls back to the current state
  const design = designs.DESIGNS.find((d) => d.id === b.design);
  const want = {
    design: design ? design.id : cur.design,
    orientation: designs.validOrientation(b.orientation) ? b.orientation : cur.orientation,
    cx: b.cx ?? cur.cx, cy: b.cy ?? cur.cy, zoom: b.zoom ?? cur.zoom,
    text: designs.TEXT_MODES.includes(b.text) ? b.text : cur.text,
  };
  const party = p.party_id ? db.prepare('SELECT * FROM parties WHERE id = ?').get(p.party_id) : null;
  images.rendering.add(p.id);
  try {
    const l = await images.renderPrint(p.id, want, designs.bannerText(settings.get('bannerText'), partydate.withDate(party, p.created_at), want.text));
    db.prepare('UPDATE photos SET design = ?, orientation = ?, crop_cx = ?, crop_cy = ?, crop_zoom = ?, banner_mode = ?, layout_v = layout_v + 1 WHERE id = ?')
      .run(l.design, l.orientation, l.cx, l.cy, l.zoom, l.text, p.id);
    const name = (designs.DESIGNS.find((d) => d.id === l.design) || {}).name || l.design;
    logEvent({ partyId: p.party_id, actor: who(req), ip: req.ip, action: 'abzug', photoId: p.id, detail: l.design === 'ohne' ? 'Banner removed' : `Banner changed: ${name}, ${l.orientation === 'hoch' ? 'portrait' : 'landscape'}, ${l.text === 'datum' ? 'date only' : 'name and date'}` });
    res.json({ ok: true, layout: l });
  } catch (e) {
    res.status(400).json({ error: 'The print could not be created again.' });
  } finally {
    images.rendering.delete(p.id);
  }
}));

r.post('/photos/:id/reprint', staff, (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  if (!features.on('print')) return res.status(403).json({ error: 'Printing is switched off.' });
  const copies = Math.max(1, Math.min(5, parseInt(req.body.copies, 10) || 1));
  const jobId = printing.enqueue({ photoId: p.id, requestedBy: `${who(req)} (reprint)`, copies });
  logEvent({ partyId: p.party_id, actor: who(req), ip: req.ip, action: 'druck', photoId: p.id, detail: `Reprint ${copies}×` });
  res.json({ jobId });
});

r.post('/photos/:id/mail', admin, (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  if (!features.on('mail')) return res.status(403).json({ error: 'Sending photos by mail is switched off.' });
  const to = String(req.body.to || '').trim().toLowerCase();
  if (!validEmail(to)) return res.status(400).json({ error: 'Invalid mail address' });
  const m = mailer.enqueue({ photoId: p.id, recipients: [to], lang: req.body.lang });
  logEvent({ partyId: p.party_id, actor: who(req), ip: req.ip, action: 'mail', photoId: p.id, detail: `to ${m.masked}` });
  res.json({ ok: true });
});

r.delete('/photos/:id', admin, (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  db.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').run(p.id);
  images.removeFiles(p.id);
  logEvent({ partyId: p.party_id, actor: who(req), ip: req.ip, action: 'geloescht', photoId: p.id, detail: `Photo #${p.no} deleted` });
  res.json({ ok: true });
});

r.get('/photos-export.zip', admin, (req, res) => {
  const party = req.query.party || (activeParty() || {}).id;
  const rows = db.prepare('SELECT id, no FROM photos WHERE party_id = ? AND deleted = 0 ORDER BY no').all(party);
  res.attachment('photobox-fotos.zip');
  const entries = [];
  for (const p of rows) {
    try { entries.push({ name: `foto-${String(p.no).padStart(4, '0')}.jpg`, path: images.filePath(p.id, 'orig') }); } catch { /* skipped */ }
  }
  writeZip(res, entries).then(() => res.end(), () => res.destroy());
});

// ---------- Log ----------
function logQuery(q) {
  const where = [];
  const args = [];
  if (q.action) { where.push('e.action = ?'); args.push(String(q.action)); }
  if (q.q) {
    const s = `%${String(q.q).slice(0, 60)}%`;
    where.push('(e.actor LIKE ? OR e.ip LIKE ? OR e.detail LIKE ? OR CAST(p.no AS TEXT) = ?)');
    args.push(s, s, s, String(q.q).replace(/^#0*/, ''));
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

r.get('/log', admin, (req, res) => {
  const { sql, args } = logQuery(req.query);
  const limit = Math.min(500, parseInt(req.query.limit, 10) || 100);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const rows = db.prepare(`SELECT e.*, p.no AS photo_no FROM events e LEFT JOIN photos p ON p.id = e.photo_id ${sql} ORDER BY e.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  res.json(rows.map((e) => ({ at: e.at, actor: e.actor, action: e.action, photoId: e.photo_id, photoNo: e.photo_no, detail: e.detail, ip: e.ip })));
});

r.get('/log.csv', admin, (req, res) => {
  const { sql, args } = logQuery(req.query);
  const rows = db.prepare(`SELECT e.*, p.no AS photo_no FROM events e LEFT JOIN photos p ON p.id = e.photo_id ${sql} ORDER BY e.id DESC LIMIT 20000`).all(...args);
  // Excel would run cells starting with = + - @ as a formula. A leading apostrophe prevents that.
  const esc = (v) => { const t = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
  const lines = ['Time;Device;Action;Photo;Details;IP'].concat(rows.map((e) => [new Date(e.at).toISOString(), e.actor, e.action, e.photo_no ? '#' + e.photo_no : '', e.detail, e.ip].map(esc).join(';')));
  res.attachment('photobox-protokoll.csv');
  res.type('text/csv').send('﻿' + lines.join('\r\n'));
});

// ---------- Devices ----------
r.get('/devices', admin, (req, res) => {
  const rows = db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM photos p WHERE p.device_id = d.id AND p.deleted = 0) AS photos FROM devices d ORDER BY d.last_seen DESC LIMIT 500`).all();
  res.json(rows.map((d) => ({ id: d.id, kind: d.kind, name: d.name, nick: d.nick || '', userAgent: d.user_agent, lastSeen: d.last_seen, lastIp: d.last_ip, blocked: !!d.blocked, printsUsed: d.prints_used, mailsUsed: d.mails_used, photos: d.photos })));
});

r.patch('/devices/:id', admin, (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const b = req.body || {};
  if (b.name !== undefined) db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(String(b.name).trim().slice(0, 60) || d.name, d.id);
  if (b.nick !== undefined) db.prepare('UPDATE devices SET nick = ? WHERE id = ?').run(cleanNick(b.nick) || null, d.id);
  if (b.blocked !== undefined) db.prepare('UPDATE devices SET blocked = ? WHERE id = ?').run(b.blocked ? 1 : 0, d.id);
  if (b.resetLimits) db.prepare('UPDATE devices SET prints_used = 0, mails_used = 0 WHERE id = ?').run(d.id);
  const detail = b.blocked === true ? 'blocked' : b.blocked === false ? 'unblocked' : b.resetLimits ? 'limits reset' : b.nick !== undefined && b.name === undefined ? 'guest name changed' : 'renamed';
  logEvent({ deviceId: d.id, actor: who(req), ip: req.ip, action: 'geraet', detail: `${d.name}: ${detail}` });
  res.json({ ok: true });
});

r.post('/pairing-codes', admin, (req, res) => {
  const code = String(require('crypto').randomInt(100000, 1000000));
  const expiresAt = now() + 10 * 60_000;
  db.prepare('INSERT OR REPLACE INTO pairing_codes (code, expires_at, used) VALUES (?,?,0)').run(code, expiresAt);
  logEvent({ actor: who(req), ip: req.ip, action: 'geraet', detail: 'Pairing code for box created' });
  res.json({ code, expiresAt });
});

// ---------- Printers ----------
r.get('/printers', admin, wrap(async (req, res) => {
  const s = settings.getAll();
  res.json({ printers: await printing.listPrinters(), activePrinter: s.activePrinter, paused: s.printingPaused, options: s.printOptions,
    host: s.printerHost, status: printing.status(), supplies: printing.supplies(),
    ippPrinters: printers.list().map((p) => ({ ...p, supplies: printers.supplies(p) })), activePrinterId: printers.activeId(), maxPrinters: printers.MAX });
}));
r.get('/printers/discover', admin, wrap(async (req, res) => res.json(await printing.discover())));
r.post('/printers', admin, wrap(async (req, res) => {
  await printing.addPrinter(req.body || {});
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `Printer ${req.body.name} added` });
  res.json({ ok: true });
}));
r.delete('/printers/:name', admin, wrap(async (req, res) => {
  await printing.removePrinter(req.params.name);
  if (settings.get('activePrinter') === req.params.name) settings.update({ activePrinter: '' });
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `Printer ${req.params.name} removed` });
  res.json({ ok: true });
}));
// Printers on the Wi-Fi, directly via IPP (no driver). Several possible, one is active.
r.post('/printers/ipp', admin, wrap(async (req, res) => {
  const body = req.body || {};
  const uri = require('../ipp').normalizeUri(body.host);
  if (!uri) return res.status(400).json({ error: 'Please enter the IP address of the printer, for example 192.168.1.50' });
  const found = await printing.checkPrinter(uri);
  let p = printers.add({ ...body, host: found.uri });
  if (found.caps && found.caps.tlsFingerprint) p = printers.setTls(p.id, found.uri, found.caps.tlsFingerprint);
  let activated = false;
  if (!printers.activeId()) { await printing.switchTo(p.id); activated = true; }
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `Printer ${p.name} created (${p.uri})`.slice(0, 200) });
  res.json({ ok: true, printer: p, activated, pageSize: printing.status().queue.pageSize });
}));
r.put('/printers/ipp/:id', admin, wrap(async (req, res) => {
  const body = req.body || {};
  const before = printers.get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Printer not found' });
  const isActive = printers.activeId() === before.id;
  if ((body.host !== undefined || body.repin === true) && isActive && db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE status = 'druckt'").get().c) {
    return res.status(409).json({ error: 'Printing right now. Please wait until the job is finished.' });
  }
  const p = printers.update(before.id, body);
  if (isActive) { printers.sync(); printing.invalidate(); await printing.ensureQueue().catch(() => {}); await printing.pollPrinter().catch(() => {}); }
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `Printer ${p.name} changed${body.repin === true ? ', new certificate will be accepted' : ''}`.slice(0, 200) });
  res.json({ ok: true, printer: printers.get(p.id) });
}));
r.delete('/printers/ipp/:id', admin, wrap(async (req, res) => {
  const p = printers.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Printer not found' });
  printers.remove(p.id);
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `Printer ${p.name} removed`.slice(0, 200) });
  res.json({ ok: true });
}));
r.post('/printers/ipp/:id/activate', admin, wrap(async (req, res) => {
  if (!printers.get(req.params.id)) return res.status(404).json({ error: 'Printer not found' });
  const p = await printing.switchTo(req.params.id);
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `${p.name} is now the photo box printer`.slice(0, 200) });
  res.json({ ok: true, status: printing.status() });
}));
// Reset the counters for paper and ink after changing them
r.post('/supplies/reset', admin, wrap(async (req, res) => {
  const what = String((req.body && req.body.what) || '');
  if (!['set', 'kassette'].includes(what)) return res.status(400).json({ error: 'Unknown counter' });
  const id = String((req.body && req.body.id) || printers.activeId());
  if (id && !printers.get(id)) return res.status(404).json({ error: 'Printer not found' });
  const sup = printing.resetSupplies(what, id);
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: what === 'set' ? 'New set inserted, counter reset' : 'Ink cassette changed, counter reset' });
  res.json(sup);
}));
// Correct the counters by hand, e.g. after prints sent straight from a phone past the box.
// delta > 0: that many more prints used, < 0: undo a wrong correction. Optionally counted for the active party.
r.post('/supplies/adjust', admin, wrap(async (req, res) => {
  const body = req.body || {};
  const delta = Number(body.delta);
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 500) return res.status(400).json({ error: 'Invalid number' });
  const id = String(body.id || printers.activeId());
  const p = id ? printers.get(id) : null;
  if (id && !p) return res.status(404).json({ error: 'Printer not found' });
  const before = p ? printers.supplies(p) : printing.supplies();
  const sup = printing.adjustSupplies(delta, id);
  // Counters stop at 0 and at the capacity: the statistics and the log take only what was actually applied,
  // so undoing with the opposite number brings both back to the same state
  const applied = sup.set ? before.setLeft - sup.setLeft : sup.cassette ? before.cassetteLeft - sup.cassetteLeft : delta;
  const party = body.party === false ? null : activeParty();
  if (party && applied) db.prepare('UPDATE parties SET extra_prints = MAX(0, extra_prints + ?) WHERE id = ?').run(applied, party.id);
  const n = (applied > 0 ? '+' : '') + applied;
  logEvent({ partyId: party ? party.id : undefined, actor: who(req), ip: req.ip, action: 'drucker',
    detail: (p ? `Counter corrected by hand: ${n} prints (${p.name})` : `Counter corrected by hand: ${n} prints`).slice(0, 200) });
  res.json(sup);
}));
r.post('/printers/:name/activate', admin, (req, res) => {
  settings.update({ activePrinter: req.params.name });
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: `${req.params.name} is now the photo box printer` });
  res.json({ ok: true });
});
r.post('/printers/:name/enable', admin, wrap(async (req, res) => {
  await printing.enablePrinter(req.params.name);
  res.json({ ok: true });
}));
r.post('/printers/test', admin, (req, res) => {
  const jobId = printing.enqueue({ photoId: 'test', requestedBy: `${who(req)} (test print)`, copies: 1 });
  logEvent({ actor: who(req), ip: req.ip, action: 'druck', detail: 'Testdruck' });
  res.json({ jobId });
});
r.post('/printing/pause', admin, (req, res) => {
  settings.update({ printingPaused: !!req.body.paused });
  logEvent({ actor: who(req), ip: req.ip, action: 'drucker', detail: req.body.paused ? 'Printing paused' : 'Printing resumed' });
  res.json({ ok: true });
});

r.get('/print-jobs', staff, (req, res) => {
  const rows = req.query.all
    ? db.prepare('SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT 100').all()
    : db.prepare("SELECT * FROM print_jobs WHERE status IN ('freigabe','wartet','druckt') ORDER BY created_at").all();
  res.json(rows.map(jobView));
});
r.post('/print-jobs/:id/approve', admin, (req, res) => {
  if (!printing.approveJob(req.params.id)) return res.status(400).json({ error: 'The job is not waiting for approval' });
  logEvent({ actor: who(req), ip: req.ip, action: 'druck', detail: 'Guest print approved' });
  res.json({ ok: true });
});
r.post('/print-jobs/:id/cancel', admin, wrap(async (req, res) => {
  if (!(await printing.cancelJob(req.params.id))) return res.status(400).json({ error: 'The job is already finished' });
  logEvent({ actor: who(req), ip: req.ip, action: 'druck', detail: 'Print job cancelled' });
  res.json({ ok: true });
}));

// ---------- Settings ----------
const designs = require('../designs');
const partydate = require('../partydate');
// ---------- Nextcloud ----------
const cloudView = () => ({ config: nextcloud.view(), status: backup.status() });
r.get('/nextcloud', admin, (req, res) => res.json(cloudView()));
r.put('/nextcloud', admin, wrap(async (req, res) => {
  nextcloud.save(req.body || {});
  // The log only shows the names of the changed fields, never values
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Nextcloud changed: ${Object.keys(req.body || {}).filter((k) => /^[A-Za-z]{1,20}$/.test(k)).join(', ')}`.slice(0, 200) });
  setImmediate(backup.tick);
  res.json(cloudView());
}));
r.post('/nextcloud/test', admin, wrap(async (req, res) => {
  const out = await nextcloud.test();
  logEvent({ actor: who(req), ip: req.ip, action: 'nextcloud', detail: 'Sign-in tested: successful' });
  res.json(out);
}));
r.get('/nextcloud/folders', admin, wrap(async (req, res) => res.json(await nextcloud.folders(typeof req.query.path === 'string' ? req.query.path : ''))));
r.post('/nextcloud/retry', admin, (req, res) => res.json({ count: backup.retry() }));
r.post('/nextcloud/backfill', admin, (req, res) => {
  const count = backup.backfill();
  logEvent({ actor: who(req), ip: req.ip, action: 'nextcloud', detail: `${count} existing photos queued for upload` });
  res.json({ count });
});

// ---------- Cloud backup: choice of storage, S3 ----------
r.get('/backup', admin, (req, res) => res.json(backup.status()));
r.put('/backup', admin, wrap(async (req, res) => {
  const b = req.body || {};
  backup.setConf({ provider: b.provider, enabled: b.enabled });
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Cloud backup: ${backup.conf().provider}, ${backup.conf().enabled ? 'on' : 'off'}` });
  res.json(backup.status());
}));
r.post('/backup/retry', admin, (req, res) => res.json({ count: backup.retry() }));
r.post('/backup/backfill', admin, (req, res) => {
  const count = backup.backfill();
  logEvent({ actor: who(req), ip: req.ip, action: backup.conf().provider, detail: `${count} existing photos queued for upload` });
  res.json({ count });
});
const s3View = () => ({ config: s3.view(), status: backup.status() });
r.get('/s3', admin, (req, res) => res.json(s3View()));
r.put('/s3', admin, wrap(async (req, res) => {
  s3.save(req.body || {});
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `S3 changed: ${Object.keys(req.body || {}).filter((k) => /^[A-Za-z]{1,20}$/.test(k) && k !== 'secretAccessKey').join(', ')}`.slice(0, 200) });
  setImmediate(backup.tick);
  res.json(s3View());
}));
r.post('/s3/test', admin, wrap(async (req, res) => {
  const out = await s3.test();
  logEvent({ actor: who(req), ip: req.ip, action: 's3', detail: 'Upload tested: successful' });
  res.json(out);
}));

// ---------- Sign-in (OpenID Connect) ----------
r.get('/login', admin, (req, res) => res.json(oidcSettings.view()));
r.put('/login', admin, wrap(async (req, res) => {
  const v = oidcSettings.save(req.body || {});
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Sign-in changed: ${Object.keys(req.body || {}).filter((k) => /^[A-Za-z]{1,20}$/.test(k) && k !== 'clientSecret').join(', ')}`.slice(0, 200) });
  res.json(v);
}));
r.post('/login/test', admin, wrap(async (req, res) => res.json(await oidcTest())));
// Public address, proxies, home network, time zone (instead of environment variables)
r.get('/server', admin, (req, res) => res.json({ ...require('../serversettings').view(), ip: req.ip, lan: require('../security').isLan(req.ip) }));
r.put('/server', admin, wrap(async (req, res) => {
  const ss = require('../serversettings');
  const next = ss.validate(req.body || {});
  // Signed in with the local password and no other sign-in: the new home network must still include this address
  if (next.lanNetworks && req.user && req.user.user === 'notfall' && !oidcSettings.effective().ready && !ss.lanWith(req.ip, next.lanNetworks)) {
    return res.status(400).json({ error: `Your address ${req.ip} would no longer count as home network. Add its network, otherwise nobody can sign in.` });
  }
  const v = ss.save(req.body || {});
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: 'Server settings changed' });
  res.json({ ...v, ip: req.ip, lan: require('../security').isLan(req.ip) });
}));
// After the local password changes, sessions opened with the old one end (except the caller's own)
function dropLocalSessions(req) {
  const keep = (req.user && req.user.sidHash) || '';
  db.prepare("DELETE FROM sessions WHERE user = 'notfall' AND id_hash != ?").run(keep);
  db.prepare('DELETE FROM devices WHERE staff_sid IS NOT NULL AND staff_sid NOT IN (SELECT id_hash FROM sessions)').run();
}
// Local admin password (home network only)
r.get('/local-admin', admin, (req, res) => res.json(localAdmin.view()));
r.put('/local-admin', admin, wrap(async (req, res) => {
  localAdmin.setPassword(req.body && req.body.password);
  dropLocalSessions(req);
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: 'Local admin password set' });
  res.json(localAdmin.view());
}));
r.delete('/local-admin', admin, wrap(async (req, res) => {
  if (!oidcSettings.effective().ready) throw new Error('Without sign-in nobody could reach the admin area anymore. Set up the sign-in first.');
  localAdmin.clear();
  dropLocalSessions(req);
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: 'Local admin password removed' });
  res.json(localAdmin.view());
}));

// ---------- Integrations and features: switch on and off ----------
r.get('/integrations', admin, (req, res) => res.json({ integrations: features.list() }));
r.put('/integrations/:id', admin, wrap(async (req, res) => {
  const id = String(req.params.id);
  const item = await features.set(id, !!(req.body && req.body.on));
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `${/^[A-Za-z]{1,20}$/.test(id) ? id : '?'} switched ${item.on ? 'on' : 'off'}` });
  if (id === 'cloud') setImmediate(backup.tick);
  res.json({ integrations: features.list() });
}));

// ?lang= picks the language of the legal templates
const langOf = (req) => (typeof req.query.lang === 'string' ? req.query.lang : req.get('accept-language'));
const settingsView = (lang) => ({ ...settings.publicView(), logo: logo.version(), logos: logo.versions(), allDesigns: designs.DESIGNS.map(designs.describe), disk: disk.status(), legalTemplates: legal.templates(settings.getAll(), lang) });
r.get('/settings', admin, (req, res) => res.json(settingsView(langOf(req))));
r.put('/settings', admin, (req, res) => {
  // Printer address and counters have their own validated routes (/printers/ipp, /supplies/reset)
  const body = { ...(req.body || {}) };
  for (const k of ['printerHost', 'activePrinter', 'setUsed', 'cassetteUsed', 'printers', 'activePrinterId', 'nextcloud', 'diskLevel', 'fixedCode', 'features', 'oidc', 'backup', 's3', 'setup', 'localAdmin']) delete body[k];
  settings.update(body);
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Changed: ${Object.keys(req.body || {}).join(', ')}`.slice(0, 200) });
  setImmediate(mailer.tick);
  res.json(settingsView(langOf(req)));
});
// Own logo for the header and the designs with a logo slot, one per look (?theme=, default: the active look).
// PNG, JPEG or WebP; stored re-encoded as PNG.
const themeParam = (req) => logo.themeOf(settings.UI_THEMES.find((x) => x === req.query.theme));
r.put('/logo', admin, express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: logo.MAX_BYTES }), wrap(async (req, res) => {
  const theme = themeParam(req);
  const l = await logo.set(req.body, theme);
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Logo uploaded for ${theme} (${l.w} x ${l.h})` });
  res.json({ theme, logo: l.version, active: logo.version() });
}));
r.delete('/logo', admin, wrap(async (req, res) => {
  const theme = themeParam(req);
  logo.remove(theme);
  logEvent({ actor: who(req), ip: req.ip, action: 'einstellungen', detail: `Logo removed for ${theme}` });
  res.json({ theme, logo: '', active: logo.version() });
}));
r.post('/mail/test', admin, wrap(async (req, res) => {
  const to = String(req.body.to || '').trim();
  if (!validEmail(to)) return res.status(400).json({ error: 'Invalid mail address' });
  await mailer.testMail(to, req.body.lang);
  res.json({ ok: true });
}));

module.exports = r;
