'use strict';
// API für Gäste-Handys und Box-Tablets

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
const partydate = require('../partydate');
const nextcloud = require('../nextcloud');
const legal = require('../legal');
const printing = require('../printing');
const mailer = require('../mailer');

const r = express.Router();

const actorOf = (req) => (req.device ? deviceLabel(req.device) : req.user ? req.user.name : 'Unbekannt');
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
    // Original (ohne Metadaten) für den Ausschnitt-Editor
    sourceUrl: signedFileUrl(p.id, 'orig'),
  };
}

// Erlaubte Designs und Formate für die Web-UI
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

// Wunsch des Geräts auf das einschränken, was der Admin erlaubt
function allowedLayout(s, want) {
  const r = designs.resolve(s);
  const out = { ...want };
  out.design = r.ids.includes(want.design) ? want.design : r.defaultDesign;
  out.text = designs.resolveText(s, want.text).mode;
  if (r.orientation !== 'wahl') out.orientation = r.orientation;
  else if (!designs.validOrientation(want.orientation)) delete out.orientation;
  return out;
}

// Bannertext eines Fotos. Bei automatischem Datum zählt der Tag der Aufnahme, auch wenn der Abzug später neu erzeugt wird.
const textFor = (s, partyId, mode, at) => designs.bannerText(s.bannerText, partydate.withDate(partyId ? db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId) : null, at), mode);

// Darf der Anfragende dieses Foto benutzen?
function loadPhoto(req, res) {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(String(req.params.id));
  if (!p) { fail(res, 404, 'Foto nicht gefunden'); return null; }
  if (req.device) {
    if (req.device.kind === 'gast' && p.device_id !== req.device.id) { fail(res, 404, 'Foto nicht gefunden'); return null; }
    if (req.device.kind === 'box' && p.device_id !== req.device.id) { fail(res, 404, 'Foto nicht gefunden'); return null; }
  }
  return p;
}

// ---------- Zustand für Überwachung und HEALTHCHECK (ohne Anmeldung, ohne interne Details) ----------
const startedAt = Date.now();
r.get('/health', (req, res) => {
  const st = printing.status();
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'fehler',
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    printer: { configured: !!st.configured, reachable: !!st.reachable, state: st.state, problems: (st.problems || []).map((p) => p.code), checkedAt: st.checkedAt || null },
    mailReady: mailer.mailReady(),
  });
});

// ---------- Info ----------
r.get('/info', (req, res) => {
  const s = settings.getAll();
  // Wer angemeldet ist, hat auf jedem seiner Geräte keine Limits, auch auf einem, das früher mit Code beigetreten ist
  const staffDev = !!(req.device && (req.device.staff_sid || isStaff(req)));
  const p = req.device && req.device.kind === 'gast' && !staffDev ? db.prepare('SELECT * FROM parties WHERE id = ?').get(req.device.party_id) : activeParty();
  res.json({
    party: p ? { name: p.name, dateLabel: partydate.dateLabel(p), open: partyOpen(p) || staffDev } : null,
    limits: { maxCopies: s.maxCopies, guestPrintLimit: s.guestPrintLimit, guestMailLimit: s.guestMailLimit, maxRecipients: s.maxRecipients },
    mail: mailer.mailReady(),
    box: s.boxEnabled !== false,
    ui: settings.uiView(s),
    layout: layoutInfo(s),
    login: { entra: cfg.oidc.ready, emergency: cfg.emergencyAdmin.enabled && isLan(req.ip) },
    device: req.device ? { kind: req.device.kind, name: req.device.name, nick: req.device.nick || '', printsUsed: staffDev ? 0 : req.device.prints_used, mailsUsed: staffDev ? 0 : req.device.mails_used, blocked: !!req.device.blocked, staff: staffDev } : null,
    user: req.user ? { name: req.user.name, given: req.user.given || '', role: req.user.role } : null,
  });
});

// Impressum und Datenschutzerklärung, für alle lesbar
r.get('/legal', (req, res) => res.json(legal.view()));

// ---------- Geräte ----------
// Gast tritt mit dem Party-Code bei (steckt im QR-Code)
r.post('/devices/join', limit('join', 20, 10 * 60_000), (req, res) => {
  let code = String((req.body && req.body.code) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Angemeldete Admins und Helfer brauchen auf diesem Gerät keinen Code, solange die Anmeldung gilt
  if (!code && isStaff(req)) {
    const party = activeParty();
    if (!party) return fail(res, 403, 'Gerade läuft keine Party.', 'party_closed');
    const sd = staffDevice('gast', req, party.id, req.body && req.body.name);
    if (sd.created) logEvent({ partyId: party.id, deviceId: sd.id, actor: req.user.name, ip: req.ip, action: 'beigetreten', detail: 'ohne Code, über die Anmeldung' });
    return res.json({ token: sd.token, device: { name: sd.name, nick: sd.nick || '' } });
  }
  if (code.length !== 6) return fail(res, 400, 'Der Party-Code hat 6 Zeichen.');
  const s = settings.getAll();
  // Obergrenze über alle Adressen hinweg, gegen verteiltes Durchprobieren
  if (!hit('join-global', 400, 10 * 60_000)) return fail(res, 429, 'Gerade melden sich sehr viele an. Bitte kurz warten.');
  code = code.slice(0, 3) + '-' + code.slice(3);
  let p = db.prepare('SELECT * FROM parties WHERE code = ?').get(code);
  // Fester Code: führt immer zur gerade aktiven Party
  const fixed = !p && s.fixedCodeEnabled && s.fixedCode && safeEqual(code, s.fixedCode);
  if (fixed) {
    p = activeParty();
    if (!p || !partyOpen(p)) return fail(res, 403, 'Gerade läuft keine Party. Schau später noch einmal vorbei.', 'party_closed');
  }
  if (!p) {
    logEvent({ actor: 'Unbekannt', ip: req.ip, action: 'abgewiesen', detail: 'Ungültiger Party-Code' });
    return fail(res, 404, 'Diesen Party-Code gibt es nicht.', 'bad_code');
  }
  if (!partyOpen(p)) return fail(res, 403, 'Der Gäste-Zugang ist gerade geschlossen.', 'party_closed');
  if (req.device && req.device.kind === 'gast' && req.device.party_id === p.id && !req.device.blocked) {
    return res.json({ token: null, device: { name: req.device.name, nick: req.device.nick || '' } });
  }
  // Das Handy schickt den Namen mit, den der Gast früher einmal eingegeben hat (freiwillig)
  const d = createDevice('gast', req, p.id, req.body && req.body.name);
  logEvent({ partyId: p.id, deviceId: d.id, actor: deviceLabel(d), ip: req.ip, action: 'beigetreten', detail: fixed ? 'über festen Code' : 'über Party-Code' });
  res.json({ token: d.token, device: { name: d.name, nick: d.nick || '' } });
});

// Gast gibt sich selbst einen Namen (freiwillig). Leer = Name wieder entfernen.
// Der Name ist nur in der Verwaltung und im Protokoll sichtbar, nie für andere Gäste und nie auf dem Abzug.
r.put('/devices/me/name', limit('nick', 120, 10 * 60_000), requireDevice(['gast']), (req, res) => {
  const d = req.device;
  if (!d) return fail(res, 403, 'Nur für Gäste-Handys.');
  const nick = cleanNick(req.body && req.body.name);
  if ((d.nick || '') !== nick) {
    db.prepare('UPDATE devices SET nick = ? WHERE id = ?').run(nick || null, d.id);
    logEvent({ partyId: d.party_id, deviceId: d.id, actor: deviceLabel({ name: d.name, nick }), ip: req.ip, action: 'geraet', detail: nick ? (d.nick ? `Name geändert (vorher „${d.nick}“)` : 'Name eingetragen') : `Name entfernt (vorher „${d.nick}“)` });
  }
  res.json({ name: d.name, nick });
});

// Box-Tablet mit Kopplungscode aus dem Admin koppeln
r.post('/devices/pair', limit('pair', 10, 10 * 60_000), (req, res) => {
  if (settings.get('boxEnabled') === false) return fail(res, 403, 'Die Box-Ansicht ist gerade ausgeschaltet.', 'box_off');
  const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
  // Angemeldete Admins und Helfer koppeln dieses Gerät ohne Code. Die Kopplung gilt, solange die Anmeldung gilt.
  if (!code && isStaff(req)) {
    const sd = staffDevice('box', req, null);
    if (sd.created) logEvent({ deviceId: sd.id, actor: req.user.name, ip: req.ip, action: 'gekoppelt', detail: 'Box ohne Code, über die Anmeldung' });
    return res.json({ token: sd.token, device: { name: sd.name } });
  }
  // Der Kopplungscode hat nur 6 Ziffern. Deshalb zusätzlich eine Obergrenze über alle Adressen hinweg.
  if (!hit('pair-global', 40, 10 * 60_000)) return fail(res, 429, 'Zu viele Kopplungsversuche. Bitte in ein paar Minuten erneut versuchen.');
  const row = db.prepare('SELECT * FROM pairing_codes WHERE code = ? AND used = 0 AND expires_at > ?').get(code, now());
  if (!row) {
    logEvent({ actor: 'Unbekannt', ip: req.ip, action: 'abgewiesen', detail: 'Ungültiger Kopplungscode' });
    return fail(res, 400, 'Der Kopplungscode ist ungültig oder abgelaufen.');
  }
  db.prepare('UPDATE pairing_codes SET used = 1 WHERE code = ?').run(code);
  const d = createDevice('box', req, null);
  logEvent({ deviceId: d.id, actor: d.name, ip: req.ip, action: 'gekoppelt', detail: 'Box-Tablet gekoppelt' });
  res.json({ token: d.token, device: { name: d.name } });
});

// ---------- Fotos ----------
r.post(
  '/photos',
  limit('upload', 30, 5 * 60_000),
  requireDevice(),
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '15mb' }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(res, 400, 'Kein Bild empfangen (JPEG, PNG oder WebP).');
    if (req.device && !isStaff(req) && !hit(`upload-dev|${req.device.id}`, 20, 5 * 60_000)) return fail(res, 429, 'Zu viele Fotos in kurzer Zeit. Kurz warten.');
    const party = req.party;
    if (!party) return fail(res, 409, 'Es ist keine Party aktiv.');
    const id = newId(12);
    try {
      const s = settings.getAll();
      const want = allowedLayout(s, { design: String(req.query.design || ''), orientation: String(req.query.o || ''), text: String(req.query.t || '') });
      const dims = await images.processUpload(id, req.body, want, designs.bannerText(s.bannerText, partydate.withDate(party), want.text));
      const l = dims.layout;
      const no = db.prepare('SELECT COALESCE(MAX(no),0)+1 AS n FROM photos WHERE party_id = ?').get(party.id).n;
      const source = req.device ? req.device.kind : 'admin';
      // Die IP steht nur im internen Protokoll (Admin), nie im Foto und nie in einer Antwort an Gäste.
      db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,ip,width,height,created_at,design,orientation,crop_cx,crop_cy,crop_zoom,banner_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, no, party.id, req.device ? req.device.id : null, source, req.ip, dims.width, dims.height, now(), l.design, l.orientation, l.cx, l.cy, l.zoom, l.text);
      logEvent({ partyId: party.id, deviceId: req.device && req.device.id, actor: actorOf(req), ip: req.ip, action: 'hochgeladen', photoId: id, detail: `${dims.width} × ${dims.height}, Metadaten entfernt` });
      nextcloud.enqueue(id);
      res.json(photoView(db.prepare('SELECT * FROM photos WHERE id = ?').get(id)));
    } catch (e) {
      images.removeFiles(id);
      fail(res, 400, 'Das Bild konnte nicht verarbeitet werden.');
    }
  }
);

// Design, Format und Ausschnitt nachträglich ändern (vor dem Drucken)
const { rendering } = images;
r.patch('/photos/:id/layout', limit('layout', 300, 5 * 60_000), requireDevice(), async (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  // Jeder Aufruf rechnet ein Bild neu: pro Gerät begrenzen (viele Gäste teilen sich oft eine Adresse)
  if (req.device && !isStaff(req) && !hit(`layout-dev|${req.device.id}`, 40, 5 * 60_000)) return fail(res, 429, 'Zu viele Änderungen in kurzer Zeit. Kurz warten.');
  if (rendering.has(p.id)) return fail(res, 409, 'Der Abzug wird gerade neu erzeugt. Bitte kurz warten.');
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
    fail(res, 400, 'Der Abzug konnte nicht neu erzeugt werden.');
  } finally {
    rendering.delete(p.id);
  }
});

// Ebene eines Designs (Banner, Rahmen) als PNG: für die Vorschau über dem Kamerabild und im Editor.
// Der Server rendert sie mit denselben Schriften wie den Abzug, deshalb sieht die Vorschau genauso aus.
// Ohne Anmeldung abrufbar, weil <img> keinen Geräteschlüssel mitschickt. Enthält nur Partyname und Datum.
r.get('/designs/:id/overlay.png', limit('design', 3000, 5 * 60_000), async (req, res) => {
  // Aus der Anfrage wird nur ausgewählt: Design, Format und Textart kommen als feste Werte aus designs.js zurück,
  // der Text stammt aus den Einstellungen. Nichts aus der Anfrage landet in der Antwort.
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const d = designs.DESIGNS.find((x) => x.id === req.params.id);
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const o = designs.ORIENTATIONS.find((x) => x === req.query.o) || 'quer';
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const mode = designs.TEXT_MODES.find((x) => x === req.query.t) || 'party';
  if (!d) return fail(res, 404, 'Unbekanntes Design');
  try {
    const png = await images.overlayPng(d.id, o, designs.bannerText(settings.get('bannerText'), partydate.withDate(activeParty()), mode));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(png);
  } catch (e) {
    fail(res, 500, 'Die Vorschau konnte nicht erzeugt werden.');
  }
});

r.get('/photos/:id', requireDevice(), (req, res) => {
  const p = loadPhoto(req, res);
  if (p) res.json(photoView(p));
});

// Drucken
r.post('/photos/:id/print', limit('print', 20, 10 * 60_000), requireDevice(), (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  const s = settings.getAll();
  const copies = Math.max(1, Math.min(s.maxCopies, parseInt(req.body && req.body.copies, 10) || 1));
  const d = req.device;
  let needsApproval = false;
  // Limits gelten für Gäste, nicht für angemeldete Admins und Helfer
  if (d && d.kind === 'gast' && !isStaff(req)) {
    if (d.prints_used + copies > s.guestPrintLimit) {
      logEvent({ partyId: p.party_id, deviceId: d.id, actor: deviceLabel(d), ip: req.ip, action: 'abgewiesen', photoId: p.id, detail: `Drucklimit erreicht (${d.prints_used}/${s.guestPrintLimit})` });
      return fail(res, 429, `Pro Handy sind ${s.guestPrintLimit} Abzüge möglich. Frag den Gastgeber, wenn du mehr willst.`, 'limit');
    }
    const partyCount = db.prepare("SELECT COALESCE(SUM(j.copies),0) AS c FROM print_jobs j JOIN photos ph ON ph.id = j.photo_id JOIN devices dv ON dv.id = j.device_id WHERE ph.party_id = ? AND dv.kind = 'gast' AND j.status NOT IN ('abgebrochen','fehler')").get(p.party_id).c;
    if (partyCount + copies > s.partyPrintLimit) return fail(res, 429, 'Das Druckkontingent der Party ist aufgebraucht.', 'limit');
    if (!hit(`print-ip|${ipKey(req.ip)}`, s.guestPrintLimit * 3, 3600_000)) return fail(res, 429, 'Zu viele Drucke von diesem Netz.', 'limit');
    needsApproval = s.approveExternalPrints && !isLan(req.ip);
    db.prepare('UPDATE devices SET prints_used = prints_used + ? WHERE id = ?').run(copies, d.id);
  }
  const jobId = printing.enqueue({ photoId: p.id, deviceId: d && d.id, requestedBy: d ? deviceLabel(d) : `Admin ${req.user.name}`, copies, needsApproval });
  logEvent({ partyId: p.party_id, deviceId: d && d.id, actor: actorOf(req), ip: req.ip, action: 'druck', photoId: p.id, detail: `${copies}× angefordert${needsApproval ? ', wartet auf Freigabe' : ''}` });
  res.json({ jobId, status: needsApproval ? 'freigabe' : 'wartet', position: printing.position(jobId) });
});

r.get('/print-jobs/:id', requireDevice(), (req, res) => {
  const j = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(String(req.params.id));
  if (!j || (req.device && j.device_id !== req.device.id)) return fail(res, 404, 'Unbekannter Auftrag');
  const waiting = ['wartet', 'druckt'].includes(j.status);
  res.json({ status: j.status, position: printing.position(j.id), error: j.status === 'fehler' ? 'Druck fehlgeschlagen' : null, problem: waiting ? printing.problemText() : null });
});

// Mail
r.post('/photos/:id/mail', limit('mail', 10, 10 * 60_000), requireDevice(), (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  if (!mailer.mailReady()) return fail(res, 503, 'Der Mailversand ist noch nicht eingerichtet.');
  const s = settings.getAll();
  let list = (req.body && req.body.recipients) || [];
  if (!Array.isArray(list)) list = [list];
  list = [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return fail(res, 400, 'Bitte eine Mailadresse eingeben.');
  if (list.length > s.maxRecipients) return fail(res, 400, `Höchstens ${s.maxRecipients} Empfänger.`);
  const bad = list.find((x) => !validEmail(x));
  if (bad) return fail(res, 400, `„${bad}“ sieht nicht wie eine Mailadresse aus.`);
  const d = req.device;
  if (d && d.kind === 'gast' && !isStaff(req) && d.mails_used + 1 > s.guestMailLimit) {
    return fail(res, 429, `Pro Handy sind ${s.guestMailLimit} Mails möglich.`, 'limit');
  }
  if (d && d.kind === 'box' && !isStaff(req) && !hit(`mail-box|${d.id}`, 60, 3600_000)) return fail(res, 429, 'Zu viele Mails in der letzten Stunde.');
  const partyMails = db.prepare('SELECT COUNT(*) AS c FROM mails m JOIN photos ph ON ph.id = m.photo_id WHERE ph.party_id = ?').get(p.party_id).c;
  if (!isStaff(req) && partyMails + 1 > s.partyMailLimit) return fail(res, 429, 'Das Mail-Kontingent der Party ist aufgebraucht.');
  if (d) db.prepare('UPDATE devices SET mails_used = mails_used + 1 WHERE id = ?').run(d.id);
  const m = mailer.enqueue({ photoId: p.id, deviceId: d && d.id, recipients: list });
  logEvent({ partyId: p.party_id, deviceId: d && d.id, actor: actorOf(req), ip: req.ip, action: 'mail', photoId: p.id, detail: `an ${m.masked}` });
  res.json({ ok: true, masked: list.map(maskEmail) });
});

// QR-Code zum Herunterladen aufs Handy (Box)
r.post('/photos/:id/share', limit('qr', 120, 10 * 60_000), requireDevice(), async (req, res) => {
  const p = loadPhoto(req, res);
  if (!p) return;
  const t = signedShareToken(p.id);
  const url = `${cfg.publicUrl}/#/foto/${p.id}?exp=${t.exp}&sig=${t.sig}`;
  logEvent({ partyId: p.party_id, deviceId: req.device && req.device.id, actor: actorOf(req), ip: req.ip, action: 'qr', photoId: p.id, detail: 'QR-Code zum Herunterladen angezeigt' });
  res.json({ url, qr: await QRCode.toDataURL(url, { width: 520, margin: 1 }), expiresAt: t.exp });
});

// Download-Seite hinter dem QR-Code
r.get('/share/:id', limit('share', 60, 10 * 60_000), (req, res) => {
  const id = String(req.params.id);
  if (!checkShareToken(id, req.query.exp, req.query.sig)) return fail(res, 403, 'Der Link ist abgelaufen. Lass dir an der Fotobox einen neuen QR-Code zeigen.');
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND deleted = 0').get(id);
  if (!p) return fail(res, 404, 'Foto nicht gefunden');
  logEvent({ partyId: p.party_id, actor: 'Gast per QR', ip: req.ip, action: 'download', photoId: p.id, detail: 'über QR-Code' });
  res.json(photoView(p));
});

// Dateien (nur mit gültiger Signatur oder als Admin/Helfer)
r.get('/files/:id/:variant', (req, res) => {
  const { id, variant } = req.params;
  const staff = req.user && ['admin', 'helfer'].includes(req.user.role);
  if (!staff && !checkFileSig(id, variant, req.query.exp, req.query.sig)) return fail(res, 403, 'Link abgelaufen');
  let file;
  try { file = images.filePath(id, variant); } catch { return fail(res, 404, 'Nicht gefunden'); }
  if (!fs.existsSync(file)) return fail(res, 404, 'Nicht gefunden');
  const p = db.prepare('SELECT no, deleted FROM photos WHERE id = ?').get(id);
  if (!p || p.deleted) return fail(res, 404, 'Nicht gefunden');
  res.setHeader('Cache-Control', 'private, max-age=600');
  if (req.query.dl) res.attachment(`fotobox-${String(p.no).padStart(4, '0')}.jpg`);
  // Der Pfad entsteht in images.filePath nur aus einer geprüften 24-stelligen Hex-ID und einer festen Variantenliste.
  // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile
  res.sendFile(file);
});

module.exports = r;
