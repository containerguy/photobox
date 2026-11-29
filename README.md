# Fotobox

Fotobox für den Party: Tablet mit Live-Bild und Countdown, Druck über einen Canon SELPHY, Foto per Mail oder QR-Code aufs Handy. Gäste können über einen QR-Code auch mit dem eigenen Handy Fotos machen und drucken.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `backend/` | REST-API (Node.js, Express, SQLite). Steuert Druck (CUPS), Mailversand, Rollen und Anmeldung. |
| `frontend/` | Web-UI ohne Build-Schritt. Eine App, Ansichten je nach Rolle: Gast, Box, Helfer, Admin. |
| `deploy/` | Installationsskript, systemd-Dienst und Beispiel-Konfiguration für den Raspberry Pi. |

Das Backend liefert die Web-UI gleich mit aus. Die API liegt unter `/api/v1`, die Beschreibung unter `/api/v1/openapi.json`. Wer die Web-UI getrennt hosten will, trägt die API-Adresse in `frontend/config.js` und die Herkunft in `corsOrigins` ein.

| Adresse | Für wen |
| --- | --- |
| `/` | Startseite, Eingabe des Party-Codes |
| `/#/p/<Code>` | Gäste-Handy, steckt im QR-Code des Aushangs |
| `/#/box` | Tablet der Fotobox (einmalig koppeln) |
| `/#/anmelden` | Anmeldung für Admin und Helfer |
| `/#/admin` | Verwaltung |

## Am PC ausprobieren (Testmodus)

Braucht nur Node.js 20 oder neuer. Im Testmodus wird nichts gedruckt und keine Mail verschickt.

```
cd backend
npm install
npm run hash-password        # Notfall-Passwort wählen, Hash kopieren
set FOTOBOX_EMERGENCY_HASH=<Hash>      (Linux/macOS: export ...)
set FOTOBOX_PUBLIC_URL=http://localhost:3000
npm run dev
```

Dann http://localhost:3000 öffnen, unter „Anmelden“ den Notfall-Zugang nutzen. Die Kamera der Box-Ansicht funktioniert auf `localhost` auch ohne https.

## Installation auf dem Raspberry Pi 4

1. Raspberry Pi OS (64-bit) installieren, ins Netz bringen, feste IP im Router vergeben.
2. Repo klonen und Skript starten:
   ```
   git clone https://github.com/containerguy/fotobox.git
   cd fotobox
   bash deploy/install-pi.sh
   ```
   Das Skript installiert Node.js, CUPS und Gutenprint, legt `backend/config.json` aus `deploy/config.example.json` an und richtet den Dienst `fotobox` ein.
3. `backend/config.json` prüfen: `publicUrl`, `tenantId`, `clientId`. Bei `trustProxy` am besten nur die IP des Nginx Proxy Manager eintragen, zum Beispiel `"192.168.1.5"`.
4. Nach Änderungen: `sudo systemctl restart fotobox`. Logs: `journalctl -u fotobox -f`.

Geheimnisse gehören nicht ins Repo und nicht in `config.json`, sondern in `/etc/fotobox.env` (nur root lesbar):

```
FOTOBOX_SMTP_PASS=...
FOTOBOX_EMERGENCY_HASH=...
```

## Nginx Proxy Manager

Neuen Proxy Host anlegen:

- Domain: `fotobox.example.org`
- Scheme `http`, Forward Hostname/IP: IP des Pi, Port `3000`
- „Block Common Exploits“ an, „Websockets Support“ nicht nötig
- SSL: Zertifikat von Let's Encrypt, „Force SSL“, „HTTP/2“ und „HSTS“ an
- Unter „Advanced“:
  ```
  client_max_body_size 15m;
  ```

Die Kamera im Browser funktioniert nur über https. Deshalb auch im Heimnetz die https-Adresse benutzen.

## Anmeldung mit Microsoft Entra ID

Die App ist ein öffentlicher Client mit PKCE. Es gibt kein Client-Secret.

- App-Registrierung, Plattform „Mobile und Desktopanwendungen“
- Umleitungs-URI: `https://fotobox.example.org/api/v1/auth/callback`
- App-Rollen: `Fotobox.Admin` und `Fotobox.Helfer`, den Benutzern unter „Unternehmensanwendungen“ zuweisen
- „Zuweisung erforderlich“ auf Ja
- Optionale Ansprüche im ID-Token: `email`, `preferred_username`
- Meldet Entra den Fehler `AADSTS7000218`: „Öffentliche Clientflows zulassen“ auf Ja stellen

Wer keine der beiden Rollen hat, wird abgewiesen. Admin darf alles. Helfer sieht die Übersicht und die Fotos und darf nachdrucken.

**Notfall-Zugang:** Falls Microsoft nicht erreichbar ist. `npm run hash-password` im Ordner `backend` ausführen und den Hash als `FOTOBOX_EMERGENCY_HASH` in `/etc/fotobox.env` eintragen. Der Zugang funktioniert nur aus dem Heimnetz und ist ohne Hash abgeschaltet.

## Drucker (Canon SELPHY)

1. Drucker per USB an den Pi, einschalten, Papier und Farbband einlegen.
2. In der Verwaltung unter „Drucker“ auf „Drucker suchen“, Gerät und Treiber wählen, hinzufügen, „Testdruck“.
3. Passt der Ausschnitt nicht, die Druckoptionen anpassen (Standard: `media=Postcard`, `fit-to-page`).

Hinweis zum Treiber: Der SELPHY CP1500 braucht Gutenprint 5.3.5 oder neuer. Das ist erst ab Raspberry Pi OS auf Basis von Debian 13 („Trixie“) dabei. Mit dem älteren „Bookworm“ (Gutenprint 5.3.4) funktioniert der CP1300, der CP1500 nicht. Das Installationsskript zeigt die Version am Ende an.

## Erste Party

1. Anmelden, unter „Einstellungen“ den Mailversand eintragen (SMTP-Server, Absender, Benutzer) und eine Testmail schicken. Das SMTP-Passwort kann in der Oberfläche oder in `/etc/fotobox.env` stehen.
2. Unter „Party & Aushang“ Name und Datum setzen. Optional das Gäste-WLAN in den Einstellungen eintragen, dann zeigt der Aushang zwei QR-Codes. Aushang drucken.
3. Unter „Geräte“ einen Kopplungscode erzeugen. Am Tablet `/#/box` öffnen, Code eintippen, Kamera erlauben. Über „Zum Home-Bildschirm“ läuft die Box im Vollbild.
4. Am iPad „Geführter Zugriff“ einschalten, damit niemand die App verlässt, und die automatische Sperre abschalten.

## Sicherheit in Kürze

- Gäste brauchen den Party-Code aus dem QR-Code. Der Code lässt sich neu erzeugen, der Zugang zeitlich begrenzen oder mit einem Klick sperren.
- Limits pro Handy, pro IP und pro Party für Drucke und Mails. Optional werden Drucke von außerhalb des Heimnetzes erst nach Freigabe gedruckt.
- Fotos sind nur über signierte, ablaufende Links erreichbar. Metadaten (GPS) werden beim Hochladen entfernt.
- Mailadressen werden nach dem Versand gelöscht und stehen im Protokoll nur gekürzt. IP-Adressen werden nach 7 Tagen gekürzt, Fotos nach 30 Tagen gelöscht (einstellbar).
- Admin-Sitzung als HttpOnly-Cookie, dazu Schutz gegen fremde Seitenaufrufe (CSRF) und eine strikte Content-Security-Policy.

## Update und Sicherung

```
cd fotobox && git pull && cd backend && npm ci --omit=dev && sudo systemctl restart fotobox
```

Alle Daten liegen in `backend/data/` (Datenbank, Fotos, Schlüssel). Diesen Ordner sichern. Er ist nicht im Repo.
