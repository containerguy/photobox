'use strict';
// Photobox backend: REST API under /api/v1, also serves the web UI.
// Runs behind a reverse proxy (TLS ends there).

const path = require('path');
const fs = require('fs');
const express = require('express');
const cfg = require('./config');
const settings = require('./settings');
const { db, now } = require('./db');
// Decides before anything else writes settings whether this is a new installation (first-use installer)
const setup = require('./setup');
const { readDevice, readSession } = require('./auth');
const { securityHeaders, cors } = require('./security');
const images = require('./images');
const printing = require('./printing');
const mailer = require('./mailer');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', cfg.trustProxy);
// Proxy and address can be changed in the admin area and apply right away
require('./serversettings').onChange((c) => app.set('trust proxy', c.trustProxy));
app.use(securityHeaders);

const api = express.Router();
api.use(cors);
api.use(express.json({ limit: '64kb' })); // room for the legal notice and privacy text in the settings
// Express 5 leaves req.body empty without JSON content. The routes always expect an object.
api.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
api.use(readSession);
api.use(readDevice);
api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
api.use('/auth', require('./routes/authRoutes'));
api.use('/setup', require('./routes/setupRoutes'));
api.use('/admin', require('./routes/admin'));
api.get('/openapi.json', (req, res) => res.sendFile(path.join(__dirname, 'openapi.json')));
api.use(require('./routes/public'));
api.use((req, res) => res.status(404).json({ error: 'Not found' }));
// Errors go out without internal details
api.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File too large' });
  console.error(err);
  res.status(err.status || 500).json({ error: 'Internal error' });
});
app.use('/api/v1', api);

// Web UI (can also be hosted separately; then set the API address in frontend/config.js)
if (fs.existsSync(cfg.frontendDir)) {
  app.use(express.static(cfg.frontendDir, {
    setHeaders: (res, file) => {
      if (/\.(html|webmanifest)$|sw\.js$|config\.js$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
}

// Cleanup: delete old photos, shorten IP addresses in the log
function cleanup() {
  const days = settings.get('retentionDays');
  if (days > 0) {
    const old = db.prepare('SELECT id FROM photos WHERE deleted = 0 AND created_at < ?').all(now() - days * 86400_000);
    for (const p of old) { images.removeFiles(p.id); db.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').run(p.id); }
    if (old.length) console.log(`Cleanup: ${old.length} old photos deleted`);
  }
}

// Exit cleanly when the container is stopped
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { db.close(); } catch { /* ignore */ } process.exit(0); });

const { shortenIps, purgeOld } = require('./retention');
const tidy = () => { cleanup(); shortenIps(settings.get('ipRetentionDays')); purgeOld(settings.get('logRetentionDays')); require('./auth').purgeSessions(); };
try { tidy(); } catch (e) { console.error('Cleanup:', e.message); }
setInterval(() => { try { tidy(); } catch (e) { console.error('Cleanup:', e.message); } }, 6 * 3600_000).unref();

// Disk space: check shortly after start and then every 10 minutes
const disk = require('./disk');
const diskCheck = () => disk.check(require('./mailer').sendNotice).catch((e) => console.error('Disk check:', e.message));
setTimeout(diskCheck, 15_000).unref();
setInterval(diskCheck, 10 * 60_000).unref();

app.listen(cfg.port, cfg.host, () => {
  console.log(`Photobox running on port ${cfg.port}${cfg.dryRun ? ' (DRY RUN: no real printing or mail)' : ''}`);
  console.log(`  Public address: ${cfg.publicUrl}`);
  const o = require('./oidcsettings').effective();
  console.log(`  Sign-in: ${o.ready ? (o.provider === 'entra' ? 'Entra ID' : `OpenID Connect (${o.issuer})`) : o.enabled ? 'NOT set up (admin area, Settings, Sign-in)' : 'off'}`);
  console.log(`  Emergency admin: ${require('./localadmin').enabled() ? 'on (home network only)' : 'off'}`);
  if (setup.pending()) console.log(setup.banner());
  // Take the printer address from the configuration while none was set in the web UI
  // An address set via environment variable wins (fixed setup in a container)
  const envUri = require('./ipp').normalizeUri(cfg.printerHost);
  if (cfg.printerHost && !envUri) console.error(`  Invalid printer address: ${cfg.printerHost}`);
  // The address from the environment is added as a printer. It becomes active only while no other one is chosen in the admin UI.
  const printers = require('./printers');
  try { if (envUri) printers.ensureFromEnv(envUri); } catch (e) { console.error('  Printer from the environment:', e.message); }
  const act = printers.sync();
  if (act && printing.MODE === 'ipp') settings.update({ activePrinter: printing.QUEUE });
  console.log(`  Printer: ${act ? `${act.name} (${act.uri})` : 'not set up yet'}, ${printers.list().length} configured (mode ${printing.MODE})`);
  printing.ensureQueue().then(() => printing.pollPrinter()).catch(() => {});
  const open = db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE status IN ('wartet','druckt')").get().c;
  if (open) console.log(`  Printing: resuming ${open} open jobs`);
  printing.tick();
  mailer.tick();
});
