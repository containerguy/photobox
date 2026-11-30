'use strict';
// Sign-in: Entra ID (OIDC with PKCE) and emergency admin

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
    console.error('Entra sign-in:', e.message);
    back(res, 'anmelden', 'Signing in with Microsoft is not possible right now.');
  }
});

r.get('/callback', limit('login', 20, 10 * 60_000), async (req, res) => {
  if (req.query.error) return back(res, 'anmelden', 'Sign-in cancelled.');
  try {
    const u = await oidcCallback(req, res);
    logEvent({ actor: u.user, ip: req.ip, action: 'anmeldung', detail: `Role ${u.role} via Entra ID` });
    back(res, 'admin');
  } catch (e) {
    logEvent({ actor: e.user || 'Unknown', ip: req.ip, action: 'abgewiesen', detail: `Sign-in: ${e.message}`.slice(0, 200) });
    if (!e.public) console.error('Entra sign-in:', e.message);
    // Don't pass technical error texts of the identity provider to the outside
    back(res, 'anmelden', e.public ? e.message : 'Signing in did not work. Please try again.');
  }
});

r.post('/logout', (req, res) => {
  destroySession(req, res);
  const logoutUrl = cfg.oidc.ready
    ? `https://login.microsoftonline.com/${cfg.oidc.tenantId}/oauth2/v2.0/logout?post_logout_redirect_uri=${encodeURIComponent(cfg.publicUrl + '/')}`
    : '/';
  res.json({ ok: true, logoutUrl });
});

// Sign-out URL for Entra (front channel). Cookies may not arrive here because of SameSite, so only redirect.
r.get('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

r.post('/emergency', limit('emergency', 5, 15 * 60_000), (req, res) => {
  if (!cfg.emergencyAdmin.enabled || !cfg.emergencyAdmin.passwordHash) return res.status(404).json({ error: 'Not enabled' });
  if (!isLan(req.ip)) return res.status(403).json({ error: 'Emergency access only works in the home network.' });
  if (!hit('emergency-global', 20, 3600_000)) return res.status(429).json({ error: 'Locked. Try again later.' });
  const ok = verifyPassword(String((req.body && req.body.password) || ''), cfg.emergencyAdmin.passwordHash);
  logEvent({ actor: 'Emergency admin', ip: req.ip, action: ok ? 'anmeldung' : 'abgewiesen', detail: ok ? 'Emergency access' : 'Wrong emergency password' });
  if (!ok) return res.status(401).json({ error: 'Wrong password' });
  createSession(res, req, { user: 'notfall', name: 'Emergency admin', role: 'admin' });
  res.json({ ok: true });
});

r.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  res.json({ name: req.user.name, user: req.user.user, role: req.user.role });
});

module.exports = r;
