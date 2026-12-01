'use strict';
// Imprint and privacy policy. The admin maintains the texts under "Settings" (section "Legal").
// This file only holds templates without personal data, in German and English.
// The templates are a starting point and not legal advice. The German imprint follows § 5 DDG (German law).
const settings = require('./settings');
const i18n = require('./i18n');
const oidcSettings = require('./oidcsettings');

const IMPRESSUM_DE = `# Impressum

Angaben gemäß § 5 DDG

[Vorname Nachname]
[Straße Hausnummer]
[PLZ Ort]

# Kontakt

E-Mail: [E-Mail-Adresse]
Telefon: [Telefonnummer, falls gewünscht]

# Hinweis

Diese Fotobox ist ein privates Angebot für die Gäste unserer Feiern und verfolgt keine geschäftlichen Zwecke.`;

// How admins sign in, for the privacy policy
const signIn = () => oidcSettings.effective();
function signInDe() {
  const o = signIn();
  return o.provider === 'oidc' ? `über den Anmeldedienst ${o.label || 'des Gastgebers'} (OpenID Connect)` : 'mit einem Microsoft-Konto (Microsoft Entra ID)';
}
function signInEn() {
  const o = signIn();
  return o.provider === 'oidc' ? `via the sign-in service ${o.label || 'of the host'} (OpenID Connect)` : 'with a Microsoft account (Microsoft Entra ID)';
}

// ---------- German ----------
// Describes what the Photobox actually does. Numbers come from the current settings.
function datenschutzTemplateDe(s) {
  const keep = Number(s.retentionDays) > 0 ? `Fotos werden nach ${s.retentionDays} Tagen automatisch gelöscht.` : 'Fotos bleiben gespeichert, bis der Gastgeber sie löscht.';
  const ip = Number(s.ipRetentionDays) > 0 ? `Nach ${s.ipRetentionDays} Tagen wird die IP-Adresse im Protokoll gekürzt.` : 'Die IP-Adresse bleibt im Protokoll, bis der Gastgeber es löscht.';
  const log = Number(s.logRetentionDays) > 0 ? ` Nach ${s.logRetentionDays} Tagen werden die Einträge im Protokoll und die Kennung deines Geräts gelöscht.` : '';
  const b = settings.backupOf(s);
  const where = b.provider === 's3' ? 'einen Cloud-Speicher (S3)' : 'eine Nextcloud';
  const cloud = b.enabled
    ? `\n\n# Sicherung der Fotos\n\nJedes Foto wird zusätzlich als Original ohne Banner in ${where} des Gastgebers kopiert. [Hier eintragen, wo dieser Speicher betrieben wird, zum Beispiel beim Anbieter XY in Deutschland.] Wird ein Foto in der Fotobox gelöscht, bleibt die Kopie dort liegen, bis der Gastgeber sie entfernt.`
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

Die Verwaltung ist nur für Gastgeber und Helfer. Sie melden sich ${signInDe()} an. Dabei erhält die Fotobox Name, Mailadresse und Rolle des Kontos. Gäste brauchen kein Konto.

# Cookies und Speicher im Browser

Es gibt kein Tracking, keine Werbung und keine Analyse-Dienste. Es werden keine Schriften oder Dateien von fremden Servern geladen. Die Fotobox verwendet nur, was technisch nötig ist: ein Sitzungs-Cookie für angemeldete Gastgeber und einige Einträge im Speicher deines Browsers (Kennung des Geräts, dein freiwilliger Name, das gewählte Aussehen).

# Rechtsgrundlage

Die Verarbeitung beruht auf deiner Einwilligung durch das Benutzen der Fotobox (Art. 6 Abs. 1 Buchst. a DSGVO) und auf dem berechtigten Interesse des Gastgebers an einem sicheren Betrieb (Art. 6 Abs. 1 Buchst. f DSGVO).

# Deine Rechte

Du kannst Auskunft über deine Daten verlangen, sie berichtigen oder löschen lassen, die Verarbeitung einschränken lassen, ihr widersprechen und eine Einwilligung widerrufen. Wende dich dafür an die Person im Impressum. Möchtest du ein Foto gelöscht haben, auf dem du zu sehen bist, reicht eine kurze Nachricht. Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde beschweren.`;
}

// ---------- English ----------
const IMPRESSUM_EN = `# Imprint

[First name Last name]
[Street and number]
[Postcode, city, country]

# Contact

Email: [email address]
Phone: [phone number, if wanted]

# Note

This photo box is a private service for the guests of our parties and has no commercial purpose.`;

function datenschutzTemplateEn(s) {
  const keep = Number(s.retentionDays) > 0 ? `Photos are deleted automatically after ${s.retentionDays} days.` : 'Photos are kept until the host deletes them.';
  const ip = Number(s.ipRetentionDays) > 0 ? `After ${s.ipRetentionDays} days the IP address in the log is shortened.` : 'The IP address stays in the log until the host deletes it.';
  const log = Number(s.logRetentionDays) > 0 ? ` After ${s.logRetentionDays} days the log entries and your device's identifier are deleted.` : '';
  const b = settings.backupOf(s);
  const where = b.provider === 's3' ? 'a cloud storage (S3)' : 'a Nextcloud';
  const cloud = b.enabled
    ? `\n\n# Backup of the photos\n\nEach photo is also copied as an original without banner to ${where} of the host. [Enter here where this storage is run, for example at provider XY in Germany.] If a photo is deleted in the photo box, the copy stays there until the host removes it.`
    : '';
  return `# Privacy policy

This photo box is a private service for the guests of a party. The person named in the imprint is responsible. The imprint also says how to reach them.

# What data is processed

Photos: photos you take or upload with the photo box or your phone are stored on the host's server. Capture data in the picture such as location and device (EXIF) is removed on upload. ${keep}

Name: you may enter a name. Only the host sees it in the admin area. You can change or delete it at any time.

Device and IP address: so that your phone finds its photos again and the limits for prints and mails apply, it gets a random identifier. The log records the time, type of device and IP address of your requests, so misuse can be detected. ${ip}${log}

Mail address: if you have a photo sent to you by mail, the address is only used for this mail and noted in the log. The mail is sent through the host's mail server. There is no newsletter and no advertising.

Printing: for printing, the photo is sent to the photo printer in the host's network.${cloud}

# Sign-in for hosts and helpers

The admin area is only for hosts and helpers. They sign in ${signInEn()}. The photo box receives the account's name, mail address and role. Guests don't need an account.

# Cookies and browser storage

There is no tracking, no advertising and no analytics. No fonts or files are loaded from third-party servers. The photo box only uses what is technically necessary: a session cookie for signed-in hosts and a few entries in your browser's storage (device identifier, your optional name, the chosen look and language).

# Legal basis

Processing is based on your consent by using the photo box (Art. 6(1)(a) GDPR) and on the host's legitimate interest in secure operation (Art. 6(1)(f) GDPR).

# Your rights

You can request access to your data, have it corrected or deleted, have processing restricted, object to it and withdraw consent. Contact the person in the imprint for this. If you want a photo deleted that shows you, a short message is enough. You can also complain to a data protection supervisory authority.`;
}

const IMPRESSUM = { de: IMPRESSUM_DE, en: IMPRESSUM_EN };
const PRIVACY = { de: datenschutzTemplateDe, en: datenschutzTemplateEn };
const IMPRESSUM_TEMPLATE = IMPRESSUM_DE;
const datenschutzTemplate = (s = settings.getAll(), lang) => PRIVACY[i18n.pick(lang)](s);

// Public view: the saved text, otherwise the template for the privacy policy (in the reader's language).
// An empty imprint stays empty.
function view(s = settings.getAll(), lang) {
  const l = s.legal || {};
  const own = String(l.datenschutz || '').trim();
  return {
    impressum: String(l.impressum || '').trim(),
    datenschutz: own || datenschutzTemplate(s, lang),
    datenschutzIsTemplate: !own,
  };
}

const templates = (s = settings.getAll(), lang) => { const code = i18n.pick(lang); return { impressum: IMPRESSUM[code], datenschutz: datenschutzTemplate(s, code) }; };

module.exports = { view, templates, datenschutzTemplate, IMPRESSUM_TEMPLATE, IMPRESSUM_EN };
