'use strict';
// API for guest phones and box tablets

const express = require('express');
const fs = require('fs');
const QRCode = require('qrcode');
const cfg = require('../config');
const settings = require('../settings');
const { db, now, newId, activeParty, logEvent } = require('../db');
const { requireDevice, createDevice, staffDevice, isStaff, partyOpen, cleanNick, deviceLabel } = require('../auth');
const { limit, hit, ipKey, isLan, safeEqual, signedFileUrl, checkFileSig, signedShareToken, checkShareToken, validEmail, maskEmail } = require('../security');
const images = require('../images');
const designs = require('../designs');
const logo = require('../logo');
const partydate = require('../partydate');
const backup = require('../backup');
require('../nextcloud');
require('../s3');
const features = require('../features');
const oidcSettings = require('../oidcsettings');
const localAdmin = require('../localadmin');
const setup = require('../setup');
const legal = require('../legal');
const printing = require('../printing');
const mailer = require('../mailer');

const r = express.Router();

const actorOf = (req) => (req.device ? deviceLabel(req.device) : req.user ? req.user.name : 'Unknown');
const fail = (res, status, error, code) => res.status(status).json({ error, code });

function photoView(p) {
  const v = `&v=${p.layout_v || 0}`;
  return {
    id: p.id,
    no: p.no,
    createdAt: p.created_at,
    width: p.width,
    height: p.height,
    layout: images.normLayout({ design: p.design, orientation: p.orientation, cx: p.crop_cx, cy: p.crop_cy, zoom: p.crop_zoom, text: p.banner_mode }),
    previewUrl: signedFileUrl(p.id, 'print') + v,
    downloadUrl: signedFileUrl(p.id, 'print', 15 * 60_000, true) + v,
    // Original (without metadata) for the crop editor
    sourceUrl: signedFileUrl(p.id, 'orig'),
  };
}

// Allowed designs and formats for the web UI
function layoutInfo(s) {
  const r = designs.resolve(s);
  return {
    designs: r.enabled.map(designs.describe),
    defaultDesign: r.defaultDesign,
    orientation: r.orientation,
    defaultOrientation: r.defaultOrientation,
    text: (({ default: d, choice }) => ({ default: d, choice }))(designs.resolveText(s)),
    sizes: designs.SIZES,
    maxZoom: images.MAX_ZOOM,
  };
}

// Limit the device's wish to what the admin allows
function allowedLayout(s, want) {
  const r = designs.resolve(s);
  const out = { ...want };
  out.design = r.ids.includes(want.design) ? want.design : r.defaultDesign;
  out.text = designs.resolveText(s, want.text).mode;
  if (r.orientation !== 'wahl') out.orientation = r.orientation;
  else if (!designs.validOrientation(want.orientation)) delete out.orientation;
  return out;
}

// Banner text of a photo. With an automatic date, the day the photo was taken counts, even if the print is created again later.
const textFor = (s, partyId, mode, at) => designs.bannerText(s.bannerText, partydate.withDate(partyId ? db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId) : null, at), mode);

// May the requester use this photo?
function loadPhoto(req, res) {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(String(req.params.id));
  if (!p) { fail(res, 404, 'Photo not found'); return null; }
  if (req.device) {
    if (req.device.kind === 'gast' && p.device_id !== req.device.id) { fail(res, 404, 'Photo not found'); return null; }
    if (req.device.kind === 'box' && p.device_id !== req.device.id) { fail(res, 404, 'Photo not found'); return null; }
  }
  return p;
}

// ---------- State for monitoring and HEALTHCHECK (no sign-in, no internal details) ----------
const startedAt = Date.now();
r.get('/health', (req, res) => {
  const st = printing.status();
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'error',
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    printer: { configured: !!st.configured, reachable: !!st.reachable, state: st.state, problems: (st.problems || []).map((p) => p.code), checkedAt: st.checkedAt || null },
    mailReady: mailer.mailReady(),
  });
});

// ---------- Info ----------
function loginInfo(req) {
  const o = oidcSettings.effective();
  return { oidc: o.ready, provider: o.provider, label: o.label, entra: o.ready && o.provider === 'entra', emergency: localAdmin.enabled() && isLan(req.ip) };
}
r.get('/info', (req, res) => {
  const s = settings.getAll();
  // Signed-in users have no limits on any of their devices, also on one that joined with a code earlier
  const staffDev = !!(req.device && (req.device.staff_sid || isStaff(req)));
  const p = req.device && req.device.kind === 'gast' && !staffDev ? db.prepare('SELECT * FROM parties WHERE id = ?').get(req.device.party_id) : activeParty();
  res.json({
    party: p ? { name: p.name, dateLabel: partydate.dateLabel(p), open: partyOpen(p) || staffDev } : null,
    limits: { maxCopies: s.maxCopies, guestPrintLimit: s.guestPrintLimit, guestMailLimit: s.guestMailLimit, maxRecipients: s.maxRecipients },
    mail: features.on('mail') && mailer.mailReady(),
    print: features.on('print'),
    box: s.boxEnabled !== false,
    ui: { ...settings.uiView(s), logo: logo.version() },
    layout: layoutInfo(s),
    login: loginInfo(req),
    setup: setup.pending(),
    device: req.device ? { kind: req.device.kind, name: req.device.name, nick: req.device.nick || '', printsUsed: staffDev ? 0 : req.device.prints_used, mailsUsed: staffDev ? 0 : req.device.mails_used, blocked: !!req.device.blocked, staff: staffDev } : null,
    user: req.user ? { name: req.user.name, given: req.user.given || '', role: req.user.role } : null,
  });
});

// Imprint and privacy policy, readable by everyone. ?lang= picks the language of the privacy template.
r.get('/legal', (req, res) => res.json(legal.view(settings.getAll(), typeof req.query.lang === 'string' ? req.query.lang : req.get('accept-language'))));

// ---------- Devices ----------
// A guest joins with the party code (it is in the QR code)
r.post('/devices/join', limit('join', 20, 10 * 60_000), (req, res) => {
  let code = String((req.body && req.body.code) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Signed-in admins and helpers need no code on this device while the sign-in is valid
  if (!code && isStaff(req)) {
    const party = activeParty();
    if (!party) return fail(res, 403, 'No party is running right now.', 'party_closed');
    const sd = staffDevice('gast', req, party.id, req.body && req.body.name);
    if (sd.created) logEvent({ partyId: party.id, deviceId: sd.id, actor: req.user.name, ip: req.ip, action: 'beigetreten', detail: 'without a code, via sign-in' });
    return res.json({ token: sd.token, device: { name: sd.name, nick: sd.nick || '' } });
  }
  if (code.length !== 6) return fail(res, 400, 'The party code has 6 characters.');
  const s = settings.getAll();
  // Upper limit across all addresses, against distributed guessing
  if (!hit('join-global', 400, 10 * 60_000)) return fail(res, 429, 'Very many people are joining right now. Please wait a moment.');
  code = code.slice(0, 3) + '-' + code.slice(3);
  let p = db.prepare('SELECT * FROM parties WHERE code = ?').get(code);
  // Fixed code: always leads to the currently active party
  const fixed = !p && s.fixedCodeEnabled && s.fixedCode && safeEqual(code, s.fixedCode);
  if (fixed) {
    p = activeParty();
    if (!p || !partyOpen(p)) return fail(res, 403, 'No party is running right now. Check back later.', 'party_closed');
  }
  if (!p) {
    logEvent({ actor: 'Unknown', ip: req.ip, action: 'abgewiesen', detail: 'Invalid party code' });
    return fail(res, 404, 'This party code does not exist.', 'bad_code');
  }
  if (!partyOpen(p)) return fail(res, 403, 'Guest access is closed right now.', 'party_closed');
  if (req.device && req.device.kind === 'gast' && req.device.party_id === p.id && !req.device.blocked) {
    return res.json({ token: null, device: { name: req.device.name, nick: req.device.nick || '' } });
  }
  // The phone sends along the name the guest entered earlier (optional)
  const d = createDevice('gast', req, p.id, req.body && req.body.name);
  logEvent({ partyId: p.id, deviceId: d.id, actor: deviceLabel(d), ip: req.ip, action: 'beigetreten', detail: fixed ? 'via fixed code' : 'via party code' });
  res.json({ token: d.token, device: { name: d.name, nick: d.nick || '' } });
});

// A guest gives themselves a name (optional). Empty = remove the name again.
// The name is only visible in the admin area and the log, never to other guests and never on the print.
r.put('/devices/me/name', limit('nick', 120, 10 * 60_000), requireDevice(['gast']), (req, res) => {
  const d = req.device;
  if (!d) return fail(res, 403, 'Only for guest phones.');
  const nick = cleanNick(req.body && req.body.name);
  if ((d.nick || '') !== nick) {
    db.prepare('UPDATE devices SET nick = ? WHERE id = ?').run(nick || null, d.id);
    logEvent({ partyId: d.party_id, deviceId: d.id, actor: deviceLabel({ name: d.name, nick }), ip: req.ip, action: 'geraet', detail: nick ? (d.nick ? `Name changed (was "${d.nick}")` : 'Name entered') : `Name removed (was "${d.nick}")` });
  }
  res.json({ name: d.name, nick });
});

// Pair a box tablet with a pairing code from the admin area
r.post('/devices/pair', limit('pair', 10, 10 * 60_000), (req, res) => {
  if (settings.get('boxEnabled') === false) return fail(res, 403, 'The box view is switched off right now.', 'box_off');
  const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
  // Signed-in admins and helpers pair this device without a code. The pairing is valid while the sign-in is valid.
  if (!code && isStaff(req)) {
    const sd = staffDevice('box', req, null);
    if (sd.created) logEvent({ deviceId: sd.id, actor: req.user.name, ip: req.ip, action: 'gekoppelt', detail: 'Box without a code, via sign-in' });
    return res.json({ token: sd.token, device: { name: sd.name } });
  }
  // The pairing code has only 6 digits, so there is also an upper limit across all addresses.
  if (!hit('pair-global', 40, 10 * 60_000)) return fail(res, 429, 'Too many pairing attempts. Please try again in a few minutes.');
  const row = db.prepare('SELECT * FROM pairing_codes WHERE code = ? AND used = 0 AND expires_at > ?').get(code, now());
  if (!row) {
    logEvent({ actor: 'Unknown', ip: req.ip, action: 'abgewiesen', detail: 'Invalid pairing code' });
    return fail(res, 400, 'The pairing code is invalid or has expired.');
  }
  db.prepare('UPDATE pairing_codes SET used = 1 WHERE code = ?').run(code);
  const d = createDevice('box', req, null);
  logEvent({ deviceId: d.id, actor: d.name, ip: req.ip, action: 'gekoppelt', detail: 'Box tablet paired' });
  res.json({ token: d.token, device: { name: d.name } });
});

// ---------- Photos ----------
r.post(
  '/photos',
  limit('upload', 30, 5 * 60_000),
  requireDevice(),
  (req, res, next) => { req.t0 = performance.now(); next(); },
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '15mb' }),
  async (req, res) => {
    const t1 = performance.now();
    if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(res, 400, 'No image received (JPEG, PNG or WebP).');
    if (req.device && !isStaff(req) && !hit(`upload-dev|${req.device.id}`, 20, 5 * 60_000)) return fail(res, 429, 'Too many photos in a short time. Wait a moment.');
    const party = req.party;
    if (!party) return fail(res, 409, 'No party is active.');
    const id = newId(12);
    try {
      const s = settings.getAll();
      const want = allowedLayout(s, { design: String(req.query.design || ''), orientation: String(req.query.o || ''), text: String(req.query.t || '') });
      const dims = await images.processUpload(id, req.body, want, designs.bannerText(s.bannerText, partydate.withDate(party), want.text));
      const l = dims.layout;
      const no = db.prepare('SELECT COALESCE(MAX(no),0)+1 AS n FROM photos WHERE party_id = ?').get(party.id).n;
      const source = req.device ? req.device.kind : 'admin';
      // The IP is only in the internal log (admin), never in the photo and never in an answer to guests.
      db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,ip,width,height,created_at,design,orientation,crop_cx,crop_cy,crop_zoom,banner_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, no, party.id, req.device ? req.device.id : null, source, req.ip, dims.width, dims.height, now(), l.design, l.orientation, l.cx, l.cy, l.zoom, l.text);
      logEvent({ partyId: party.id, deviceId: req.device && req.device.id, actor: actorOf(req), ip: req.ip, action: 'hochgeladen', photoId: id, detail: `${dims.width} × ${dims.height}, metadata removed` });
      backup.enqueue(id);
      // How long receiving and processing took (browser dev tools, network tab, "Timing")
      res.setHeader('Server-Timing', `recv;dur=${Math.round(t1 - req.t0)}, proc;dur=${Math.round(performance.now() - t1)}`);
      res.json(photoView(db.prepare('SELECT * FROM photos WHERE id = ?').get(id)));
    } catch (e) {
      images.removeFiles(id);
      fail(res, 400, 'The image could not be processed.');
    }
  }
);

// Change design, format and crop afterwards (before printing)
const { rendering } = images;
r.patch('/photos/:id/layout', limit('layout', 300, 5 * 60_000), requireDevice(), async (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  // Every call renders an image again: limit per device (many guests often share one address)
  if (req.device && !isStaff(req) && !hit(`layout-dev|${req.device.id}`, 40, 5 * 60_000)) return fail(res, 429, 'Too many changes in a short time. Wait a moment.');
  if (rendering.has(p.id)) return fail(res, 409, 'The print is being created again right now. Please wait a moment.');
  const b = req.body || {};
  const s = settings.getAll();
  const cur = images.normLayout({ design: p.design, orientation: p.orientation, cx: p.crop_cx, cy: p.crop_cy, zoom: p.crop_zoom, text: p.banner_mode });
  const want = allowedLayout(s, {
    design: typeof b.design === 'string' ? b.design : cur.design,
    orientation: typeof b.orientation === 'string' ? b.orientation : cur.orientation,
    cx: b.cx ?? cur.cx, cy: b.cy ?? cur.cy, zoom: b.zoom ?? cur.zoom,
    text: typeof b.text === 'string' ? b.text : cur.text,
  });
  if (!want.orientation) want.orientation = cur.orientation;
  rendering.add(p.id);
  try {
    const l = await images.renderPrint(p.id, want, textFor(s, p.party_id, want.text, p.created_at));
    db.prepare('UPDATE photos SET design = ?, orientation = ?, crop_cx = ?, crop_cy = ?, crop_zoom = ?, banner_mode = ?, layout_v = layout_v + 1 WHERE id = ?')
      .run(l.design, l.orientation, l.cx, l.cy, l.zoom, l.text, p.id);
    res.json(photoView(db.prepare('SELECT * FROM photos WHERE id = ?').get(p.id)));
  } catch (e) {
    fail(res, 400, 'The print could not be created again.');
  } finally {
    rendering.delete(p.id);
  }
});

// ?theme= on the logo and the design previews: the active look for everyone, other looks only for admins
// (logos of an event that is not on yet stay private). Unknown or not allowed = active look.
function lookOf(req) {
  const t = settings.UI_THEMES.find((x) => x === req.query.theme);
  return t && (t === settings.uiView().theme || (req.user && req.user.role === 'admin')) ? t : undefined;
}

// Layer of a design (banner, frame) as PNG: for the preview over the camera picture and in the editor.
// The server renders it with the same fonts as the print, so the preview looks exactly the same.
// Available without sign-in because <img> doesn't send a device key. Only contains party name and date.
r.get('/designs/:id/overlay.png', limit('design', 3000, 5 * 60_000), async (req, res) => {
  // The request only selects: design, format and text mode come back as fixed values from designs.js,
  // the text comes from the settings. Nothing from the request ends up in the answer.
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const d = designs.DESIGNS.find((x) => x.id === req.params.id);
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const o = designs.ORIENTATIONS.find((x) => x === req.query.o) || 'quer';
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const mode = designs.TEXT_MODES.find((x) => x === req.query.t) || 'party';
  // Logo of another look, for the preview in the settings before saving (only known looks, other looks only for admins)
  const theme = lookOf(req);
  if (!d) return fail(res, 404, 'Unknown design');
  try {
    const png = await images.overlayPng(d.id, o, designs.bannerText(settings.get('bannerText'), partydate.withDate(activeParty()), mode), theme);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(png);
  } catch (e) {
    fail(res, 500, 'The preview could not be created.');
  }
});

// Own logo (Settings → Look): header of the web UI and designs with a logo slot. Readable without sign-in like the
// design previews, because <img> sends no device key. ?v= is only for the browser cache (changes with each logo).
// ?theme= picks the logo of another look (settings page), default is the active look.
r.get('/logo.png', limit('design', 3000, 5 * 60_000), (req, res) => {
  const l = logo.get(lookOf(req));
  if (!l) return fail(res, 404, 'No logo');
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(l.png);
});

r.get('/photos/:id', requireDevice(), (req, res) => {
  const p = loadPhoto(req, res);
  if (p) res.json(photoView(p));
});

// Printing
r.post('/photos/:id/print', limit('print', 20, 10 * 60_000), requireDevice(), (req, res) => {
  if (!features.on('print')) return fail(res, 403, 'Printing is switched off.', 'off');
  const p = loadPhoto(req, res);
  if (!p) return;
  const s = settings.getAll();
  const copies = Math.max(1, Math.min(s.maxCopies, parseInt(req.body && req.body.copies, 10) || 1));
  const d = req.device;
  let needsApproval = false;
  // Limits apply to guests, not to signed-in admins and helpers
  if (d && d.kind === 'gast' && !isStaff(req)) {
    if (d.prints_used + copies > s.guestPrintLimit) {
      logEvent({ partyId: p.party_id, deviceId: d.id, actor: deviceLabel(d), ip: req.ip, action: 'abgewiesen', photoId: p.id, detail: `Print limit reached (${d.prints_used}/${s.guestPrintLimit})` });
      return fail(res, 429, `${s.guestPrintLimit} prints are possible per phone. Ask the host if you want more.`, 'limit');
    }
    const partyCount = db.prepare("SELECT COALESCE(SUM(j.copies),0) AS c FROM print_jobs j JOIN photos ph ON ph.id = j.photo_id JOIN devices dv ON dv.id = j.device_id WHERE ph.party_id = ? AND dv.kind = 'gast' AND j.status NOT IN ('abgebrochen','fehler')").get(p.party_id).c;
    if (partyCount + copies > s.partyPrintLimit) return fail(res, 429, 'The print quota of the party is used up.', 'limit');
    if (!hit(`print-ip|${ipKey(req.ip)}`, s.guestPrintLimit * 3, 3600_000)) return fail(res, 429, 'Too many prints from this network.', 'limit');
    needsApproval = s.approveExternalPrints && !isLan(req.ip);
    db.prepare('UPDATE devices SET prints_used = prints_used + ? WHERE id = ?').run(copies, d.id);
  }
  const jobId = printing.enqueue({ photoId: p.id, deviceId: d && d.id, requestedBy: d ? deviceLabel(d) : `Admin ${req.user.name}`, copies, needsApproval });
  logEvent({ partyId: p.party_id, deviceId: d && d.id, actor: actorOf(req), ip: req.ip, action: 'druck', photoId: p.id, detail: `${copies}× requested${needsApproval ? ', waiting for approval' : ''}` });
  res.json({ jobId, status: needsApproval ? 'freigabe' : 'wartet', position: printing.position(jobId) });
});

r.get('/print-jobs/:id', requireDevice(), (req, res) => {
  const j = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(String(req.params.id));
  if (!j || (req.device && j.device_id !== req.device.id)) return fail(res, 404, 'Unknown job');
  const waiting = ['wartet', 'druckt'].includes(j.status);
  res.json({ status: j.status, position: printing.position(j.id), error: j.status === 'fehler' ? 'Printing failed' : null, problem: waiting ? printing.problemText() : null });
});

// Mail
r.post('/photos/:id/mail', limit('mail', 10, 10 * 60_000), requireDevice(), (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  if (!features.on('mail')) return fail(res, 403, 'Sending photos by mail is switched off.', 'off');
  if (!mailer.mailReady()) return fail(res, 503, 'Sending mail is not set up yet.');
  const s = settings.getAll();
  let list = (req.body && req.body.recipients) || [];
  if (!Array.isArray(list)) list = [list];
  list = [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return fail(res, 400, 'Please enter a mail address.');
  if (list.length > s.maxRecipients) return fail(res, 400, `At most ${s.maxRecipients} recipients.`);
  const bad = list.find((x) => !validEmail(x));
  if (bad) return fail(res, 400, `"${bad}" doesn't look like a mail address.`);
  const d = req.device;
  if (d && d.kind === 'gast' && !isStaff(req) && d.mails_used + 1 > s.guestMailLimit) {
    return fail(res, 429, `${s.guestMailLimit} mails are possible per phone.`, 'limit');
  }
  if (d && d.kind === 'box' && !isStaff(req) && !hit(`mail-box|${d.id}`, 60, 3600_000)) return fail(res, 429, 'Too many mails in the last hour.');
  const partyMails = db.prepare('SELECT COUNT(*) AS c FROM mails m JOIN photos ph ON ph.id = m.photo_id WHERE ph.party_id = ?').get(p.party_id).c;
  if (!isStaff(req) && partyMails + 1 > s.partyMailLimit) return fail(res, 429, 'The mail quota of the party is used up.');
  if (d) db.prepare('UPDATE devices SET mails_used = mails_used + 1 WHERE id = ?').run(d.id);
  const m = mailer.enqueue({ photoId: p.id, deviceId: d && d.id, recipients: list, lang: req.body && req.body.lang });
  logEvent({ partyId: p.party_id, deviceId: d && d.id, actor: actorOf(req), ip: req.ip, action: 'mail', photoId: p.id, detail: `to ${m.masked}` });
  res.json({ ok: true, masked: list.map(maskEmail) });
});

// QR code for downloading to the phone (box)
r.post('/photos/:id/share', limit('qr', 120, 10 * 60_000), requireDevice(), async (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  const t = signedShareToken(p.id);
  const url = `${cfg.publicUrl}/#/foto/${p.id}?exp=${t.exp}&sig=${t.sig}`;
  logEvent({ partyId: p.party_id, deviceId: req.device && req.device.id, actor: actorOf(req), ip: req.ip, action: 'qr', photoId: p.id, detail: 'QR code for downloading shown' });
  res.json({ url, qr: await QRCode.toDataURL(url, { width: 520, margin: 1 }), expiresAt: t.exp });
});

// Download page behind the QR code
r.get('/share/:id', limit('share', 60, 10 * 60_000), (req, res) => {
  const id = String(req.params.id);
  if (!checkShareToken(id, req.query.exp, req.query.sig)) return fail(res, 403, 'The link has expired. Get a new QR code shown at the photo box.');
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(id);
  if (!p) return fail(res, 404, 'Photo not found');
  logEvent({ partyId: p.party_id, actor: 'Guest via QR', ip: req.ip, action: 'download', photoId: p.id, detail: 'via QR code' });
  res.json(photoView(p));
});

// Files (only with a valid signature or as admin/helper)
r.get('/files/:id/:variant', (req, res) => {
  const { id, variant } = req.params;
  const staff = req.user && ['admin', 'helfer'].includes(req.user.role);
  if (!staff && !checkFileSig(id, variant, req.query.exp, req.query.sig)) return fail(res, 403, 'Link expired');
  let file;
  try { file = images.filePath(id, variant); } catch { return fail(res, 404, 'Not found'); }
  if (!fs.existsSync(file)) return fail(res, 404, 'Not found');
  const p = db.prepare('SELECT no, deleted FROM photos WHERE id = ?').get(id);
  if (!p || p.deleted) return fail(res, 404, 'Not found');
  res.setHeader('Cache-Control', 'private, max-age=600');
  if (req.query.dl) res.attachment(`photobox-${String(p.no).padStart(4, '0')}.jpg`);
  // In images.filePath the path is only built from a checked 24-digit hex id and a fixed list of variants.
  // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile
  res.sendFile(file);
});

module.exports = r;
