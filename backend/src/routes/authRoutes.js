'use strict';
// Anmeldung: Entra ID (OIDC mit PKCE) und Notfall-Admin

const express = require('express');
const cfg = require('../config');
const { logEvent } = require('../db');
const { oidcStart, oidcCallback, destroySession, createSession, verifyPassword } = require('../auth');
const { limit, isLan, hit } = require('../security');

const r = express.Router();

const back = (res, hash, msg) => res.redirect(`/#/${hash}${msg ? '?fehler=' + encodeURIComponent(msg) : ''}`);

r.get('/login', limit('login', 20, 10 * 60_000), async (req, res) => {
  try {
    await oidcStart(req, res);
  } catch (e) {
    console.error('Entra-Anmeldung:', e.message);
    back(res, 'anmelden', 'Anmeldung über Microsoft ist gerade nicht möglich.');
  }
});

r.get('/callback', limit('login', 20, 10 * 60_000), async (req, res) => {
  if (req.query.error) return back(res, 'anmelden', 'Anmeldung abgebrochen.');
  try {
    const u = await oidcCallback(req, res);
    logEvent({ actor: u.user, ip: req.ip, action: 'anmeldung', detail: `Rolle ${u.role} über Entra ID` });
    back(res, 'admin');
  } catch (e) {
    logEvent({ actor: e.user || 'Unbekannt', ip: req.ip, action: 'abgewiesen', detail: `Anmeldung: ${e.message}`.slice(0, 200) });
    if (!e.public) console.error('Entra-Anmeldung:', e.message);
    // Technische Fehlertexte des Anmeldedienstes nicht nach außen geben
    back(res, 'anmelden', e.public ? e.message : 'Die Anmeldung hat nicht geklappt. Bitte erneut versuchen.');
  }
});

r.post('/logout', (req, res) => {
  destroySession(req, res);
  const logoutUrl = cfg.oidc.ready
    ? `https://login.microsoftonline.com/${cfg.oidc.tenantId}/oauth2/v2.0/logout?post_logout_redirect_uri=${encodeURIComponent(cfg.publicUrl + '/')}`
    : '/';
  res.json({ ok: true, logoutUrl });
});

// Abmelde-URL für Entra (Front-Channel). Cookies kommen hier wegen SameSite evtl. nicht an, daher nur Weiterleitung.
r.get('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

r.post('/emergency', limit('emergency', 5, 15 * 60_000), (req, res) => {
  if (!cfg.emergencyAdmin.enabled || !cfg.emergencyAdmin.passwordHash) return res.status(404).json({ error: 'Nicht aktiviert' });
  if (!isLan(req.ip)) return res.status(403).json({ error: 'Der Notfall-Zugang geht nur im Heimnetz.' });
  if (!hit('emergency-global', 20, 3600_000)) return res.status(429).json({ error: 'Gesperrt. Später erneut versuchen.' });
  const ok = verifyPassword(String((req.body && req.body.password) || ''), cfg.emergencyAdmin.passwordHash);
  logEvent({ actor: 'Notfall-Admin', ip: req.ip, action: ok ? 'anmeldung' : 'abgewiesen', detail: ok ? 'Notfall-Zugang' : 'Falsches Notfall-Passwort' });
  if (!ok) return res.status(401).json({ error: 'Falsches Passwort' });
  createSession(res, req, { user: 'notfall', name: 'Notfall-Admin', role: 'admin' });
  res.json({ ok: true });
});

r.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Nicht angemeldet' });
  res.json({ name: req.user.name, user: req.user.user, role: req.user.role });
});

module.exports = r;
