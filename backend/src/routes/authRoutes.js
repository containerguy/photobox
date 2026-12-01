'use strict';
// Sign-in: OpenID Connect (Entra ID or any provider, with PKCE) and emergency admin

const express = require('express');
const cfg = require('../config');
const { logEvent } = require('../db');
const { oidcStart, oidcCallback, logoutUrl, destroySession, createSession, verifyPassword } = require('../auth');
const oidcSettings = require('../oidcsettings');
const localAdmin = require('../localadmin');
const { limit, isLan, hit } = require('../security');

const r = express.Router();

const back = (res, hash, msg) => res.redirect(`/#/${hash}${msg ? '?fehler=' + encodeURIComponent(msg) : ''}`);

r.get('/login', limit('login', 20, 10 * 60_000), async (req, res) => {
  try {
    await oidcStart(req, res);
  } catch (e) {
    console.error('Sign-in:', e.message);
    back(res, 'anmelden', 'Signing in is not possible right now.');
  }
});

r.get('/callback', limit('login', 20, 10 * 60_000), async (req, res) => {
  if (req.query.error) return back(res, 'anmelden', 'Sign-in cancelled.');
  try {
    const u = await oidcCallback(req, res);
    logEvent({ actor: u.user, ip: req.ip, action: 'anmeldung', detail: `Role ${u.role} via ${oidcSettings.effective().provider === 'entra' ? 'Entra ID' : 'OpenID Connect'}` });
    back(res, 'admin');
  } catch (e) {
    logEvent({ actor: e.user || 'Unknown', ip: req.ip, action: 'abgewiesen', detail: `Sign-in: ${e.message}`.slice(0, 200) });
    if (!e.public) console.error('Sign-in:', e.message);
    // Don't pass technical error texts of the identity provider to the outside
    back(res, 'anmelden', e.public ? e.message : 'Signing in did not work. Please try again.');
  }
});

r.post('/logout', async (req, res) => {
  const wasOidc = !!(req.user && req.user.user !== 'notfall');
  destroySession(req, res);
  res.json({ ok: true, logoutUrl: wasOidc ? await logoutUrl() : '/' });
});

// Sign-out URL for the provider (front channel). Cookies may not arrive here because of SameSite, so only redirect.
r.get('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

r.post('/emergency', limit('emergency', 5, 15 * 60_000), (req, res) => {
  const stored = localAdmin.hash();
  if (!stored) return res.status(404).json({ error: 'Not enabled' });
  if (!isLan(req.ip)) return res.status(403).json({ error: 'Emergency access only works in the home network.' });
  if (!hit('emergency-global', 20, 3600_000)) return res.status(429).json({ error: 'Locked. Try again later.' });
  const ok = verifyPassword(String((req.body && req.body.password) || ''), stored);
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
