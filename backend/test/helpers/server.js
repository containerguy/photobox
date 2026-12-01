'use strict';
// Start the real server as its own process with its own data directory (dry run: no printing, no mail).
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

async function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

async function startServer(env = {}, { prefix = 'photobox-srv-', dataDir } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const child = spawn(process.execPath, ['src/server.js', '--dry-run'], {
    cwd: path.join(__dirname, '..', '..'),
    env: { ...process.env, PHOTOBOX_PORT: String(port), PHOTOBOX_HOST: '127.0.0.1', PHOTOBOX_DATA_DIR: dir, PHOTOBOX_PUBLIC_URL: base, PHOTOBOX_OIDC_ENABLED: '0', PHOTOBOX_CONFIG: path.join(dir, 'no-config.json'), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/v1/health')).ok) break; } catch { /* still starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  const db = new Database(path.join(dir, 'photobox.db'));
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  // Sign-in as after the OIDC login: row in sessions plus cookie
  function login(role, user = `${role}@example.org`) {
    const sid = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO sessions (id_hash,user,name,role,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(sha(sid), user, role, role, Date.now(), Date.now() + 3600_000);
    return `fb_session=${sid}`;
  }
  async function call(method, url, { cookie, token, body, from, headers = {}, raw, type } = {}) {
    const h = { 'X-Photobox': '1', ...headers };
    if (cookie) h.Cookie = cookie;
    if (token) h.Authorization = `Device ${token}`;
    if (from) h['X-Forwarded-For'] = from;
    if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
    if (raw) h['Content-Type'] = type;
    const send = method === 'GET' ? undefined : raw || (body !== undefined ? JSON.stringify(body) : undefined);
    const r = await fetch(base + url, { method, headers: h, body: send, redirect: 'manual' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, text, body: json, headers: r.headers };
  }
  function stop() { try { db.close(); } catch { /* ignore */ } child.kill(); }
  return { base, dir, db, login, call, stop, output: () => output };
}

module.exports = { startServer };
