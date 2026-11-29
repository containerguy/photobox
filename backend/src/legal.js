'use strict';
// Impressum und Datenschutzerklärung. Die Texte pflegt der Admin unter „Einstellungen“ (Bereich „Rechtliches“).
// Hier stehen nur Vorlagen ohne persönliche Daten. Die Vorlagen sind eine Starthilfe und keine Rechtsberatung.
const settings = require('./settings');

const IMPRESSUM_TEMPLATE = `# Impressum

Angaben gemäß § 5 DDG

[Vorname Nachname]
[Straße Hausnummer]
[PLZ Ort]

# Kontakt

E-Mail: [E-Mail-Adresse]
Telefon: [Telefonnummer, falls gewünscht]

# Hinweis

Diese Fotobox ist ein privates Angebot für die Gäste unserer Feiern und verfolgt keine geschäftlichen Zwecke.`;

// Beschreibt, was die Fotobox tatsächlich tut. Zahlen kommen aus den aktuellen Einstellungen.
function datenschutzTemplate(s = settings.getAll()) {
  const keep = Number(s.retentionDays) > 0 ? `Fotos werden nach ${s.retentionDays} Tagen automatisch gelöscht.` : 'Fotos bleiben gespeichert, bis der Gastgeber sie löscht.';
  const ip = Number(s.ipRetentionDays) > 0 ? `Nach ${s.ipRetentionDays} Tagen wird die IP-Adresse im Protokoll gekürzt.` : 'Die IP-Adresse bleibt im Protokoll, bis der Gastgeber es löscht.';
  const log = Number(s.logRetentionDays) > 0 ? ` Nach ${s.logRetentionDays} Tagen werden die Einträge im Protokoll und die Kennung deines Geräts gelöscht.` : '';
  const cloud = s.nextcloud && s.nextcloud.enabled
    ? '\n\n# Sicherung der Fotos\n\nJedes Foto wird zusätzlich als Original ohne Banner in eine Nextcloud des Gastgebers kopiert. [Hier eintragen, wo diese Nextcloud betrieben wird, zum Beispiel beim Anbieter XY in Deutschland.] Wird ein Foto in der Fotobox gelöscht, bleibt die Kopie dort liegen, bis der Gastgeber sie entfernt.'
    : '';
  return `# Datenschutzerklärung

Diese Fotobox ist ein privates Angebot für die Gäste einer Feier. Verantwortlich ist die im Impressum genannte Person. Dort steht auch, wie du sie erreichst.

# Welche Daten verarbeitet werden

Fotos: Fotos, die du mit der Fotobox oder mit deinem Handy aufnimmst oder hochlädst, werden auf dem Server des Gastgebers gespeichert. Aufnahmedaten im Bild wie Ort und Gerät (EXIF) werden beim Hochladen entfernt. ${keep}

Name: Du kannst freiwillig einen Namen angeben. Ihn sieht nur der Gastgeber in der Verwaltung. Du kannst ihn jederzeit ändern oder löschen.

Gerät und IP-Adresse: Damit dein Handy seine Fotos wiederfindet und die Limits für Abzüge und Mails gelten, bekommt es eine zufällige Kennung. Im Protokoll stehen Zeitpunkt, Art des Geräts und IP-Adresse deiner Zugriffe, um Missbrauch erkennen zu können. ${ip}${log}

Mailadresse: Wenn du dir ein Foto per Mail schicken lässt, wird die Adresse nur für diesen Versand verwendet und im Protokoll vermerkt. Der Versand läuft über den Mailserver des Gastgebers. Es gibt keinen Newsletter und keine Werbung.

Drucken: Zum Drucken wird das Foto an den Fotodrucker im Netz des Gastgebers geschickt.${cloud}

# Anmeldung für Gastgeber und Helfer

Die Verwaltung ist nur für Gastgeber und Helfer. Sie melden sich mit einem Microsoft-Konto an (Microsoft Entra ID). Dabei erhält die Fotobox Name, Mailadresse und Rolle des Kontos. Gäste brauchen kein Konto.

# Cookies und Speicher im Browser

Es gibt kein Tracking, keine Werbung und keine Analyse-Dienste. Es werden keine Schriften oder Dateien von fremden Servern geladen. Die Fotobox verwendet nur, was technisch nötig ist: ein Sitzungs-Cookie für angemeldete Gastgeber und einige Einträge im Speicher deines Browsers (Kennung des Geräts, dein freiwilliger Name, das gewählte Aussehen).

# Rechtsgrundlage

Die Verarbeitung beruht auf deiner Einwilligung durch das Benutzen der Fotobox (Art. 6 Abs. 1 Buchst. a DSGVO) und auf dem berechtigten Interesse des Gastgebers an einem sicheren Betrieb (Art. 6 Abs. 1 Buchst. f DSGVO).

# Deine Rechte

Du kannst Auskunft über deine Daten verlangen, sie berichtigen oder löschen lassen, die Verarbeitung einschränken lassen, ihr widersprechen und eine Einwilligung widerrufen. Wende dich dafür an die Person im Impressum. Möchtest du ein Foto gelöscht haben, auf dem du zu sehen bist, reicht eine kurze Nachricht. Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde beschweren.`;
}

// Öffentliche Ansicht: gespeicherter Text, sonst beim Datenschutz die Vorlage. Ein leeres Impressum bleibt leer.
function view(s = settings.getAll()) {
  const l = s.legal || {};
  const own = String(l.datenschutz || '').trim();
  return {
    impressum: String(l.impressum || '').trim(),
    datenschutz: own || datenschutzTemplate(s),
    datenschutzIsTemplate: !own,
  };
}

const templates = (s = settings.getAll()) => ({ impressum: IMPRESSUM_TEMPLATE, datenschutz: datenschutzTemplate(s) });

module.exports = { view, templates, datenschutzTemplate, IMPRESSUM_TEMPLATE };
