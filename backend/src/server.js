'use strict';
// Fotobox-Backend: REST-API unter /api/v1, liefert die Web-UI aus.
// Läuft hinter dem Nginx Proxy Manager (TLS endet dort).

const path = require('path');
const fs = require('fs');
const express = require('express');
const cfg = require('./config');
const settings = require('./settings');
const { db, now } = require('./db');
const { readDevice, readSession } = require('./auth');
const { securityHeaders, cors } = require('./security');
const images = require('./images');
const printing = require('./printing');
const mailer = require('./mailer');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', cfg.trustProxy);
app.use(securityHeaders);

const api = express.Router();
api.use(cors);
api.use(express.json({ limit: '64kb' })); // Platz für Impressum und Datenschutztext in den Einstellungen
// Express 5 lässt req.body ohne JSON-Inhalt leer. Die Routen erwarten immer ein Objekt.
api.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
api.use(readSession);
api.use(readDevice);
api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
api.use('/auth', require('./routes/authRoutes'));
api.use('/admin', require('./routes/admin'));
api.get('/openapi.json', (req, res) => res.sendFile(path.join(__dirname, 'openapi.json')));
api.use(require('./routes/public'));
api.use((req, res) => res.status(404).json({ error: 'Nicht gefunden' }));
// Fehler ohne interne Details nach außen
api.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Datei zu groß' });
  console.error(err);
  res.status(err.status || 500).json({ error: 'Interner Fehler' });
});
app.use('/api/v1', api);

// Web-UI (kann auch getrennt gehostet werden, dann API-Adresse in frontend/config.js eintragen)
if (fs.existsSync(cfg.frontendDir)) {
  app.use(express.static(cfg.frontendDir, {
    setHeaders: (res, file) => {
      if (/\.(html|webmanifest)$|sw\.js$|config\.js$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
}

// Aufräumen: alte Fotos löschen, IP-Adressen im Protokoll kürzen
function cleanup() {
  const days = settings.get('retentionDays');
  if (days > 0) {
    const old = db.prepare('SELECT id FROM photos WHERE deleted = 0 AND created_at < ?').all(now() - days * 86400_000);
    for (const p of old) { images.removeFiles(p.id); db.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').run(p.id); }
    if (old.length) console.log(`Aufräumen: ${old.length} alte Fotos gelöscht`);
  }
}

// Sauber beenden, wenn der Container gestoppt wird
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { db.close(); } catch { /* egal */ } process.exit(0); });

const { shortenIps, purgeOld } = require('./retention');
const tidy = () => { cleanup(); shortenIps(settings.get('ipRetentionDays')); purgeOld(settings.get('logRetentionDays')); require('./auth').purgeSessions(); };
try { tidy(); } catch (e) { console.error('Aufräumen:', e.message); }
setInterval(() => { try { tidy(); } catch (e) { console.error('Aufräumen:', e.message); } }, 6 * 3600_000).unref();

// Speicherplatz: kurz nach dem Start und dann alle 10 Minuten prüfen
const disk = require('./disk');
const diskCheck = () => disk.check(require('./mailer').sendNotice).catch((e) => console.error('Speicherprüfung:', e.message));
setTimeout(diskCheck, 15_000).unref();
setInterval(diskCheck, 10 * 60_000).unref();

app.listen(cfg.port, cfg.host, () => {
  console.log(`Fotobox läuft auf Port ${cfg.port}${cfg.dryRun ? ' (TESTMODUS: kein echter Druck/Mailversand)' : ''}`);
  console.log(`  Öffentliche Adresse: ${cfg.publicUrl}`);
  console.log(`  Entra ID: ${cfg.oidc.ready ? 'eingerichtet' : 'NICHT eingerichtet (tenantId/clientId in config.json)'}`);
  console.log(`  Notfall-Admin: ${cfg.emergencyAdmin.enabled ? 'an (nur Heimnetz)' : 'aus'}`);
  // Drucker-IP aus der Konfiguration übernehmen, solange in der Oberfläche keine gesetzt wurde
  // Eine per Umgebungsvariable gesetzte Adresse hat Vorrang (fester Betrieb im Container)
  const envUri = require('./ipp').normalizeUri(cfg.printerHost);
  if (cfg.printerHost && !envUri) console.error(`  Druckeradresse ungültig: ${cfg.printerHost}`);
  // Die Adresse aus der Umgebung wird als Drucker angelegt. Aktiv wird sie nur, solange im Admin kein anderer gewählt ist.
  const printers = require('./printers');
  try { if (envUri) printers.ensureFromEnv(envUri); } catch (e) { console.error('  Drucker aus der Umgebung:', e.message); }
  const act = printers.sync();
  if (act && printing.MODE === 'ipp') settings.update({ activePrinter: printing.QUEUE });
  console.log(`  Drucker: ${act ? `${act.name} (${act.uri})` : 'noch nicht eingerichtet'}, ${printers.list().length} angelegt (Betriebsart ${printing.MODE})`);
  printing.ensureQueue().then(() => printing.pollPrinter()).catch(() => {});
  const open = db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE status IN ('wartet','druckt')").get().c;
  if (open) console.log(`  Druck: ${open} offene Aufträge werden fortgesetzt`);
  printing.tick();
  mailer.tick();
});
