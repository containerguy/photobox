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
    features: Object.fromEntries(features.list().filter((x) => ['print', 'mail', 'box'].includes(x.id)).map((x) => [x.id, x.on])),
  });
});

// Apply everything and finish. Fails without any way into the admin area.
r.post('/', limit('setup', 20, 10 * 60_000), async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  try {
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
    if (b.mail && typeof b.mail === 'object' && b.mail.host) {
      if (b.mail.from && !validEmail(String(b.mail.from))) throw new Error('Invalid sender address');
      patch.mail = { host: b.mail.host, port: b.mail.port, secure: !!b.mail.secure, user: b.mail.user, pass: b.mail.pass, from: b.mail.from };
    }
    settings.update(patch);
    for (const id of ['print', 'mail', 'box']) {
      if (b.features && typeof b.features[id] === 'boolean') await features.set(id, b.features[id]);
    }
    const name = String(b.partyName || '').trim().slice(0, 80);
    if (name) db.prepare('UPDATE parties SET name = ? WHERE active = 1').run(name);
  } catch (e) {
    return res.status(400).json({ error: e.message });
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
