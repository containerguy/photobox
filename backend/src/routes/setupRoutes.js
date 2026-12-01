'use strict';
// First-use installer (see setup.js). Every call needs the setup code from the server log.

const express = require('express');
const cfg = require('../config');
const settings = require('../settings');
const setup = require('../setup');
const features = require('../features');
const oidcSettings = require('../oidcsettings');
const localAdmin = require('../localadmin');
const i18n = require('../i18n');
const serverSettings = require('../serversettings');
const printers = require('../printers');
const printing = require('../printing');
const ipp = require('../ipp');
const nextcloud = require('../nextcloud');
const s3 = require('../s3');
const { db, logEvent } = require('../db');
const { createSession } = require('../auth');
const { limit, isLan, validEmail } = require('../security');

const r = express.Router();
const closed = (res) => res.status(404).json({ error: 'The setup is already finished.' });
const guard = (req, res) => {
  if (!setup.pending()) { closed(res); return false; }
  if (!setup.checkCode(req.body && req.body.code)) { res.status(403).json({ error: 'Wrong setup code. It is in the server log.' }); return false; }
  return true;
};

r.get('/', (req, res) => res.json({ pending: setup.pending() }));

// Check the code and get the starting values for the form
r.post('/check', limit('setup', 20, 10 * 60_000), (req, res) => {
  if (!guard(req, res)) return;
  const o = oidcSettings.view();
  res.json({
    ok: true,
    language: settings.get('language'),
    languages: i18n.LANGUAGES,
    partyName: (db.prepare('SELECT name FROM parties WHERE active = 1').get() || {}).name || '',
    publicUrl: cfg.publicUrl,
    redirectUri: o.redirectUri,
    oidc: o,
    localAdmin: localAdmin.view(),
    lan: isLan(req.ip),
    ip: req.ip,
    server: serverSettings.view(),
    printers: printers.list().map((p) => ({ name: p.name, uri: p.uri })),
    features: Object.fromEntries(features.list().filter((x) => ['print', 'mail', 'box'].includes(x.id)).map((x) => [x.id, x.on])),
  });
});

// Check a printer address before finishing (optional step in the installer)
r.post('/printer', limit('setup', 20, 10 * 60_000), async (req, res) => {
  if (!guard(req, res)) return;
  const uri = ipp.normalizeUri(req.body.host);
  if (!uri) return res.status(400).json({ error: 'Please enter the IP address of the printer, for example 192.168.1.50' });
  try {
    const found = await printing.checkPrinter(uri);
    res.json({ ok: true, uri: found.uri, model: (found.caps && found.caps.model) || '' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Apply everything and finish. Fails without any way into the admin area.
r.post('/', limit('setup', 20, 10 * 60_000), async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  let printerUri = '';
  try {
    // Check everything first, so a refused request changes nothing
    const server = b.server && typeof b.server === 'object' ? serverSettings.validate(b.server) : {};
    if (b.password && !localAdmin.fixed() && (String(b.password).length < localAdmin.MIN_LENGTH || String(b.password).length > 200)) {
      throw new Error(`The password needs at least ${localAdmin.MIN_LENGTH} characters.`);
    }
    let mail = null;
    if (b.mail && typeof b.mail === 'object' && b.mail.host) {
      if (b.mail.from && !validEmail(String(b.mail.from))) throw new Error('Invalid sender address');
      const port = Number(b.mail.port) || 587;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
      const str = (v, n) => String(v || '').trim().slice(0, n);
      mail = { host: str(b.mail.host, 200), port, secure: !!b.mail.secure, user: str(b.mail.user, 200), pass: String(b.mail.pass || '').slice(0, 300), from: str(b.mail.from, 200) };
    }
    if (b.printer && typeof b.printer === 'object' && b.printer.host) {
      printerUri = ipp.normalizeUri(b.printer.host);
      if (!printerUri) throw new Error('Please enter the IP address of the printer, for example 192.168.1.50');
    }
    // The local password only works from the home network: do not let the new home network shut out the person setting up
    const oidcComing = oidcSettings.effective().ready || !!(b.oidc && typeof b.oidc === 'object' && b.oidc.clientId);
    if (!oidcComing && server.lanNetworks && isLan(req.ip) && !serverSettings.lanWith(req.ip, server.lanNetworks)) {
      throw new Error(`Your address ${req.ip} would no longer count as home network. Add its network, otherwise nobody can sign in.`);
    }
    if (Object.keys(server).length) serverSettings.save(b.server);
    if (b.password) localAdmin.setPassword(b.password);
    if (b.oidc && typeof b.oidc === 'object' && (b.oidc.clientId || b.oidc.issuer || b.oidc.tenantId)) {
      const { enabled, clearSecret, ...o } = b.oidc; // eslint-disable-line no-unused-vars
      oidcSettings.save({ ...o, enabled: true });
    }
    if (!localAdmin.enabled() && !oidcSettings.effective().ready) {
      throw new Error('Set a local admin password or a sign-in, otherwise nobody can reach the admin area.');
    }
    const patch = {};
    if (i18n.LANGUAGES.includes(b.language)) patch.language = b.language;
    if (mail) patch.mail = mail;
    settings.update(patch);
    for (const id of ['print', 'mail', 'box']) {
      if (b.features && typeof b.features[id] === 'boolean') await features.set(id, b.features[id]);
    }
    if (b.backup && typeof b.backup === 'object') {
      const { provider, ...c } = b.backup;
      if (provider === 'nextcloud') nextcloud.save({ url: c.url, user: c.user, pass: c.pass, folder: c.folder, mode: 'user', enabled: true });
      if (provider === 's3') s3.save({ endpoint: c.endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, pathStyle: c.pathStyle !== false, enabled: true });
    }
    const name = String(b.partyName || '').trim().slice(0, 80);
    if (name) db.prepare('UPDATE parties SET name = ? WHERE active = 1').run(name);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  // The printer is added even if it is switched off right now; the printers page shows its state
  if (printerUri) {
    try {
      let found = { uri: printerUri, caps: null };
      try { found = await printing.checkPrinter(printerUri); } catch { /* not reachable yet */ }
      const known = printers.list().find((x) => ipp.sameDevice(x.uri, found.uri));
      let p = known || printers.add({ host: found.uri, name: String(b.printer.name || '').trim().slice(0, 40) || undefined });
      if (!known && found.caps && found.caps.tlsFingerprint) p = printers.setTls(p.id, found.uri, found.caps.tlsFingerprint);
      if (!printers.activeId()) await printing.switchTo(p.id);
    } catch (e) { console.error('Setup, printer:', e.message); }
  }
  setup.markDone('installer');
  logEvent({ actor: 'Setup', ip: req.ip, action: 'einstellungen', detail: 'First-use setup finished' });
  // With a local password from the home network: signed in right away
  if (b.password && isLan(req.ip)) {
    createSession(res, req, { user: 'notfall', name: 'Emergency admin', role: 'admin' });
    return res.json({ ok: true, next: 'admin' });
  }
  res.json({ ok: true, next: 'anmelden' });
});

module.exports = r;
