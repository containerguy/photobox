# Fotobox

Fotobox für den Party: Tablet mit Live-Bild und Countdown, Druck über einen Canon SELPHY, Foto per Mail oder QR-Code aufs Handy. Gäste können über einen QR-Code auch mit dem eigenen Handy Fotos machen und drucken.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `backend/` | REST-API (Node.js, Express, SQLite). Steuert Druck, Mailversand, Rollen und Anmeldung. |
| `frontend/` | Web-UI ohne Build-Schritt. Eine App, Ansichten je nach Rolle: Gast, Box, Helfer, Admin. |
| `Dockerfile`, `docker-compose.yml` | Betrieb als Container (empfohlen). |
| `deploy/` | Alternative ohne Container: Installationsskript und systemd-Dienst für einen Raspberry Pi. |

Das Backend liefert die Web-UI gleich mit aus. Die API liegt unter `/api/v1`, die Beschreibung unter `/api/v1/openapi.json`.

| Adresse | Für wen |
| --- | --- |
| `/` | Startseite, Eingabe des Party-Codes |
| `/#/p/<Code>` | Gäste-Handy, steckt im QR-Code des Aushangs |
| `/#/box` | Tablet der Fotobox (einmalig koppeln) |
| `/#/anmelden` | Anmeldung für Admin und Helfer |
| `/#/admin` | Verwaltung |
| `/api/v1/health` | Zustand für Überwachung, ohne Anmeldung |

## Der Drucker: SELPHY CP1500 über WLAN

Die Fotobox schickt die Fotos direkt per IPP an den Drucker. Es braucht keinen Treiber, kein CUPS und kein USB-Kabel. USB über Gutenprint bitte meiden, dort hängt sich der CP1500 nach dem ersten Druck oft auf.

1. Den SELPHY ins WLAN bringen und im Router eine feste IP-Adresse vergeben.
2. Die Adresse in der Verwaltung unter „Drucker“ eintragen oder fest über `FOTOBOX_PRINTER_URI` setzen, zum Beispiel `ipp://192.168.1.50:631/ipp/print`.
3. „Testdruck“ tippen.

Was die Fotobox dabei tut:

- Jedes Foto wird auf 1872 × 1248 Pixel aufbereitet (Postkarte 100 × 148 mm bei 300 dpi), mit Partyname und Datum.
- Der Zustand des Druckers wird alle 10 Sekunden per IPP abgefragt. Papier leer, Farbband leer, Papierstau und falsches Papier oder Farbband erscheinen in der Verwaltung, an der Box und auf dem Gäste-Handy. Der Auftrag wartet, bis das Problem behoben ist.
- Der Drucker meldet keinen Füllstand. Deshalb zählt die Fotobox jeden Abzug mit: 108 pro Set, 54 pro Farbkassette (Set RP-108). Ab 10 verbleibenden Abzügen warnt die Verwaltung. Nach dem Wechsel den Zähler unter „Drucker“ zurücksetzen. Die Mengen stehen am jeweiligen Drucker.

Ohne echten Drucker testen: `node backend/src/tools/fake-printer.js 8631` starten und `FOTOBOX_PRINTER_URI=ipp://127.0.0.1:8631/ipp/print` setzen.

### Mehrere Drucker

Unter „Drucker“ lassen sich bis zu 8 Drucker anlegen, zum Beispiel zusätzlich ein Tintendrucker wie der Epson ET-2720 zum Testen. Voraussetzung: Der Drucker hängt im WLAN, beherrscht AirPrint oder IPP und nimmt JPEG an. Das prüft die Fotobox beim Anlegen.

- Jeder Drucker hat seine eigene Adresse, sein Papierformat, seine Skalierung und seinen eigenen Zähler.
- Genau einer ist der Fotobox-Drucker. Umschalten geht mit „Als Fotobox-Drucker wählen“, aber nicht, während gerade gedruckt wird.
- Papierformat „Automatisch“ nimmt, was der Drucker als eingelegt meldet. Sonst beim SELPHY die Postkarte 100 × 148 mm und bei anderen Druckern das Fotopapier 10 × 15 cm (4 × 6 Zoll, 101,6 × 152,4 mm). Bietet der Drucker keines davon an, gilt sein Standardformat. Ist der Drucker aktiv, zeigt die Verwaltung alle Formate, die er meldet.
- Das Foto hat das Seitenverhältnis 3:2. Auf A4 passt es nicht randlos. Mit der Skalierung „Ganzes Foto einpassen“ bleibt ein Rand, mit „Blatt füllen“ wird beschnitten. Nicht jeder Drucker beachtet die Angabe.
- Bei Tintendruckern die Zähler auf 0 lassen, dann wird nicht gezählt und nicht gewarnt.
- `FOTOBOX_PRINTER_URI` legt beim Start einen Drucker mit dieser Adresse an. Aktiv wird er nur, solange in der Verwaltung noch kein Drucker gewählt ist.

Einen zweiten Drucker nachstellen: `node backend/src/tools/fake-printer.js 8632 epson`.

### Verschlüsselte Verbindung (ipps)

Manche Drucker, zum Beispiel der Epson ET-2720, beantworten unverschlüsseltes IPP mit „HTTP 426 Upgrade Required“. Die Fotobox wechselt dann von selbst auf `ipps://`, also TLS auf demselben Port 631. Wer mag, trägt die Adresse gleich als `ipps://192.168.1.60` ein.

Drucker bringen ein selbst ausgestelltes Zertifikat mit, das sich nicht über eine Zertifizierungsstelle prüfen lässt. Die Fotobox merkt sich deshalb beim ersten Kontakt den Fingerabdruck (SHA-256) und lässt danach nur noch genau dieses Zertifikat zu. Zeigt der Drucker später ein anderes, wird nichts mehr gesendet und die Verwaltung meldet es. Nach einem Zurücksetzen des Druckers hilft „Neues Zertifikat übernehmen“ in der Druckerkarte. Der SELPHY bleibt bei unverschlüsseltem IPP.

## Betrieb mit Docker oder Podman

```
git clone https://github.com/containerguy/fotobox.git
cd fotobox
cp .env.example .env        # Werte prüfen
docker compose up -d --build
```

Der Container läuft als normaler Benutzer (`node`, UID 1000), braucht keine Geräte, kein USB und keine Sonderrechte, und funktioniert mit schreibgeschütztem Dateisystem. Das gilt auch für rootless Podman.

| Was | Wert |
| --- | --- |
| Dienst in `docker-compose.yml` | `fotobox` (Container `fotobox`, Image `fotobox:latest`) |
| Port | `3000` (nur http, TLS macht der Nginx Proxy Manager) |
| Daten | Volume `fotobox-data` unter `/data` (Datenbank, Fotos, Schlüssel) |
| Zustand | `GET /api/v1/health`, als `HEALTHCHECK` im Image hinterlegt |
| Netz | Der Container muss den Drucker auf Port 631 erreichen |

Einstellungen über Umgebungsvariablen:

| Variable | Bedeutung |
| --- | --- |
| `FOTOBOX_PUBLIC_URL` | Öffentliche Adresse, zum Beispiel `https://fotobox.example.org` |
| `FOTOBOX_TZ` | Zeitzone für das automatische Party-Datum, Standard `Europe/Berlin` |
| `FOTOBOX_NEXTCLOUD_PASS` | Optional: App-Passwort für die Nextcloud-Sicherung. Ohne diese Variable wird das in der Verwaltung eingegebene Passwort verschlüsselt in der Datenbank abgelegt |
| `FOTOBOX_PORT`, `FOTOBOX_HOST` | Port und Adresse, auf der das Backend lauscht (Standard `3000`, `0.0.0.0`) |
| `FOTOBOX_TRUST_PROXY` | Welche Proxys die echte Besucher-IP melden dürfen, am besten nur die IP des Nginx Proxy Manager |
| `FOTOBOX_LAN_NETWORKS` | Netze, die als Heimnetz gelten, mit Komma getrennt. Standard: alle privaten Netze. In einer DMZ einschränken |
| `FOTOBOX_OIDC_TENANT`, `FOTOBOX_OIDC_CLIENT_ID` | Anmeldung über Entra ID. `FOTOBOX_OIDC_ENABLED=0` schaltet sie ab |
| `FOTOBOX_PRINTER_URI` | Adresse eines Druckers (`ipp://` oder `ipps://`), der beim Start angelegt wird. Aktiv ist er, solange in der Verwaltung kein anderer gewählt wurde |
| `FOTOBOX_PRINT_MODE` | `ipp` (Standard, direkt an den Drucker) oder `cups` (nur ohne Container, siehe unten) |
| `FOTOBOX_DATA_DIR` | Datenordner, im Image `/data` |
| `FOTOBOX_SMTP_PASS` | Geheimnis: SMTP-Passwort |
| `FOTOBOX_EMERGENCY_HASH` | Geheimnis: Hash des Notfall-Passworts, schaltet den Notfall-Zugang ein |
| `FOTOBOX_DRY_RUN=1` | Testmodus ohne echten Druck und ohne Mailversand |

Geheimnisse stehen nur in `.env`. Die Datei ist nicht im Repo und nicht im Image.

Sicherung: das Volume `fotobox-data` sichern. Update: `git pull && docker compose up -d --build`.

## Nginx Proxy Manager

Neuen Proxy Host anlegen:

- Domain: `fotobox.example.org`
- Scheme `http`, Forward Hostname/IP: Adresse des Servers, Port `3000`
- „Block Common Exploits“ an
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

**Notfall-Zugang:** Falls Microsoft nicht erreichbar ist. Hash erzeugen mit `docker compose run --rm fotobox node src/tools/hash-password.js` und als `FOTOBOX_EMERGENCY_HASH` in `.env` eintragen, in einfachen Anführungszeichen. Der Zugang funktioniert nur aus den Netzen in `FOTOBOX_LAN_NETWORKS` und ist ohne Hash abgeschaltet.

## Erste Party

1. Anmelden, unter „Einstellungen“ (Bereich „Mail“) den Mailversand eintragen (SMTP-Server, Absender, Benutzer) und eine Testmail schicken.
2. Unter „Drucker“ die Adresse des SELPHY eintragen, Testdruck machen und die Zähler für Papier und Farbband zurücksetzen.
3. Unter „Party & Aushang“ Name und Datum setzen. Optional das Gäste-WLAN in den Einstellungen eintragen, dann zeigt der Aushang zwei QR-Codes. Mit „Mit WLAN“ und „Ohne WLAN“ oben auf der Seite lässt sich der WLAN-Teil für Vorschau und Druck ein- und ausblenden. Aushang drucken.
4. Unter „Geräte“ einen Kopplungscode erzeugen. Am Tablet `/#/box` öffnen, Code eintippen, Kamera erlauben. Über „Zum Home-Bildschirm“ läuft die Box im Vollbild.
5. Am iPad „Geführter Zugriff“ einschalten, damit niemand die App verlässt, und die automatische Sperre abschalten.

## Box-Ansicht abschalten

Die Einstellungen sind in Bereiche gegliedert: Gäste & Box, Abzug & Druck, Aussehen, Mail, Speicher & Daten, Nextcloud und Rechtliches. „Speichern“ sichert immer alle Bereiche zusammen.

Unter „Einstellungen“ lässt sich die Box-Ansicht fürs Tablet ausschalten. Dann verschwindet sie von der Startseite, gekoppelte Tablets zeigen innerhalb einer Minute nur noch einen Hinweis und können nichts mehr aufnehmen, drucken oder verschicken. Die Kopplung bleibt erhalten, die Gästeseite auf den Handys läuft weiter.

## Gäste-Name, Aussehen und automatisches Datum

- **Name für Gäste:** Auf dem Handy steht unter den Knöpfen ein Feld „Dein Name (freiwillig)“, ohne weiteren Erklärtext. Es ist nie Pflicht und kein eigener Schritt. Der Name bleibt auf dem Handy gemerkt (auch für die nächste Party) und ist nur in der Verwaltung unter „Geräte“ und im Protokoll sichtbar, nie für andere Gäste und nie auf dem Abzug. Dort lässt er sich auch wieder entfernen.
- **Aussehen der Oberfläche:** Unter „Einstellungen“ gibt es vier Vorlagen (Standard, Terminal, Nacht, Hell) und eine frei wählbare Akzentfarbe. Das gilt für Gästeseite, Box und Verwaltung, nicht für den Abzug. Schriftfarben werden automatisch so berechnet, dass sie lesbar bleiben. Es werden keine Schriften oder Dateien von außen geladen.
- **Automatisches Datum:** Hat eine Party kein festes Datum (Feld unter „Party & Aushang“ leer), steht auf Aushang, Banner und in der Mail das aktuelle Datum. Bis 5 Uhr morgens zählt noch der Vortag: Beginnt die Party am 03.12. um 20 Uhr, tragen Fotos von 23 Uhr und von 4 Uhr nachts beide den 03.12. Die Uhrzeit ist unter „Einstellungen“ änderbar, gerechnet wird in deutscher Zeit (`FOTOBOX_TZ`). Ein Abzug behält das Datum seiner Aufnahme, auch wenn er später neu erzeugt wird.

## Banner nachträglich ändern und Speicherwarnung

- **Banner gespeicherter Fotos:** Unter „Fotos“ kann der Admin bei jedem Foto „Banner ändern“ (anderes Design, Format, Text, Ausschnitt) oder „Banner entfernen“. Das Original liegt immer ohne Banner vor, der Abzug wird daraus neu erzeugt. Nachdruck, Mail und Download nutzen danach die neue Fassung. Das Original ohne Banner lässt sich getrennt herunterladen.
- **Speicherplatz:** Die Fotobox prüft alle 10 Minuten den freien Platz im Datenordner. Unter 15 % frei kommt eine Mail an den Admin, unter 5 % eine zweite, dringende (Schwellen und Empfänger unter „Einstellungen“). Pro Stufe gibt es eine Mail, die nächste erst nach einer Entwarnung. In der Übersicht steht solange ein Hinweis. Voraussetzung ist ein eingerichteter Mailversand.

## Fester Code für einen Aushang, der hängen bleibt

Unter „Party & Aushang“ lässt sich ein fester Code einschalten. Er gilt dauerhaft und führt immer zur gerade aktiven Party, der Aushang muss also nicht für jede Party neu gedruckt werden. Läuft keine Party oder ist der Gäste-Zugang gesperrt, sehen Gäste „Gerade läuft keine Party“. Oben auf der Seite wählst du, ob der Aushang den festen Code oder den Code der einen Party zeigt. Mit festem Code steht kein Partyname und kein Datum auf dem Aushang. „Neuen festen Code erzeugen“ macht den alten ungültig, zum Beispiel wenn ein Foto vom Aushang im Netz gelandet ist. Der Party-Code gilt daneben weiter.

## Nicht in Suchmaschinen

Der Party-Code steht in der Adresse hinter dem `#` (`/#/p/CODE`). Diesen Teil schickt der Browser nie an einen Server, und er wird nach dem Beitritt sofort aus Adresszeile und Verlauf entfernt. Jede Antwort der Fotobox trägt `X-Robots-Tag: noindex, nofollow, noarchive` und `Referrer-Policy: no-referrer`, die Seite zusätzlich das passende `meta`-Tag. Die `robots.txt` sperrt nur `/api/`. Die Startseite bleibt bewusst abrufbar, weil Suchmaschinen ein `noindex` nur sehen, wenn sie die Seite laden dürfen. Der Code gilt nur für eine Party und endet mit „Gäste-Zugang bis“.

## Druck übersteht Neustarts

Jeder Abzug eines Druckauftrags steht einzeln in der Datenbank (Tabelle `print_copies`). Startet der Container mitten im Druck neu, macht die Fotobox dort weiter, wo sie war: Fertige Abzüge werden nicht wiederholt, fehlende werden nachgedruckt. Jede Sendung an den Drucker trägt einen eigenen Namen. War beim Absturz unklar, ob der Drucker eine Sendung noch bekommen hat, fragt die Fotobox ihn per IPP nach diesem Namen und druckt nur dann neu, wenn er sie nicht kennt. Ist der Drucker in dem Moment nicht erreichbar, wartet der Auftrag. Drucker, die keine Auftragsliste führen, bekommen eine unklare Sendung noch einmal. Dabei kann im ungünstigsten Fall ein Abzug doppelt herauskommen, es fehlt aber keiner.

## Angemeldet ohne Code

Wer als Admin oder Helfer angemeldet ist, braucht auf diesem Gerät keinen Party-Code und keinen Kopplungscode: Gästeseite und Box-Ansicht öffnen sich direkt. Das gilt genau so lange wie die Anmeldung (12 Stunden oder bis zum Abmelden) und nur in diesem Browser. Danach fragt das Gerät wieder nach dem Code. Für Angemeldete gelten keine Limits: nicht für Fotos, Abzüge und Mails pro Gerät, nicht für das Mail-Kontingent der Party und keine Bremse bei vielen Aufnahmen hintereinander. Sie kommen auch bei gesperrtem Gäste-Zugang hinein. Gäste behalten ihre Limits. Ein Tablet, das dauerhaft als Fotobox laufen soll, wird weiter mit dem Kopplungscode gekoppelt. Das gilt auch auf einem Handy, das vorher schon mit dem Party-Code beigetreten ist. Ist noch kein Name eingetragen, steht auf der Gästeseite der Vorname aus der Anmeldung. Er lässt sich ändern oder löschen.

## Impressum und Datenschutz

Im Fuß der Startseite, der Gästeseite, der Anmeldung und der Verwaltung stehen Links zu `/#/impressum` und `/#/datenschutz`. Die Texte pflegst du unter „Einstellungen“ im Bereich „Rechtliches“ als einfachen Text: Zeilen mit `# ` am Anfang werden Überschriften, eine Leerzeile trennt Absätze. Für das Impressum gibt es eine Vorlage mit Platzhaltern in eckigen Klammern. Bleibt die Datenschutzerklärung leer, zeigt die Fotobox eine Vorlage, die zu den aktuellen Einstellungen passt (Löschfristen, Nextcloud-Sicherung). Im Repo stehen keine persönlichen Angaben. Die Vorlagen sind eine Starthilfe und keine Rechtsberatung.

## Fotos in die Nextcloud sichern

Unter „Einstellungen“ gibt es den Bereich „Nextcloud: Fotos ohne Banner sichern“. Hochgeladen wird immer das Original ohne Banner und ohne Aufnahmedaten.

- **Mit Benutzer (empfohlen):** Adresse der Nextcloud, Benutzer und ein App-Passwort eintragen, „Anmeldung testen“ drücken, dann über „Ordner auswählen“ den Zielordner anklicken. Auch Ordner, die mit dem Benutzer geteilt wurden, erscheinen dort. Auf Wunsch entsteht je Party-Tag ein Unterordner wie `2026-12-03 Party` (bis zum Tageswechsel am Morgen zählt der Vortag).
- **Mit Freigabelink:** Link einer Freigabe mit Upload-Recht eintragen. Alle Fotos landen direkt im freigegebenen Ordner, Datum und Party stehen im Dateinamen.
- **Warteschlange:** Der Upload läuft im Hintergrund. Ist die Nextcloud nicht erreichbar, bleibt das Foto in der Warteschlange und wird mit wachsendem Abstand erneut versucht. Stand und letzter Fehler stehen in den Einstellungen, in der Übersicht erscheint ein Hinweis. „Bisherige Fotos nachholen“ reiht alle vorhandenen Fotos ein.
- **Passwort:** Es wird mit AES-256-GCM verschlüsselt gespeichert (Schlüssel aus `secret.key` im Datenordner) und nie wieder angezeigt oder zurückgegeben. Alternativ kommt es aus `FOTOBOX_NEXTCLOUD_PASS`. Am besten einen eigenen Benutzer nur für die Fotobox anlegen.
- **Netz:** Die Fotobox braucht ausgehend HTTPS zur Nextcloud. Umleitungen werden nicht verfolgt, damit das Passwort nie an eine andere Adresse geht.
- Wird ein Foto in der Fotobox gelöscht, bleibt die Kopie in der Nextcloud liegen.

## Abzug: Designs, Format und Ausschnitt

- Unter „Einstellungen“ legst du den Text auf dem Banner fest (`{party}` und `{datum}` werden ersetzt), schaltest Designs frei und wählst das voreingestellte Design. Es gibt schlichte und moderne Designs sowie welche für Geburtstag, Hochzeit, Weihnachten, Silvester und Halloween.
- Jedes Design hat eine eigene, zum Anlass passende Schrift. Die Schriften liegen mit freier Lizenz im Repository (`backend/fonts`), nichts wird aus dem Internet nachgeladen.
- Auf dem Banner steht wahlweise „Name und Datum“ (die Vorlage) oder nur das Datum. Die Voreinstellung legst du fest, auf Wunsch dürfen Gäste selbst wählen.
- Gäste wählen an der Box und am Handy Design und Format (quer oder hoch). Das Format lässt sich auch fest vorgeben. Bei Hochformat wird die Datei für den Drucker automatisch gedreht.
- Die Box zeigt das Kamerabild schon im Format des Abzugs samt Banner. Was im Rahmen zu sehen ist, landet auf dem Papier.
- Nach der Aufnahme lässt sich das Foto unter „Design und Ausschnitt“ verschieben und zoomen. Das Original bleibt erhalten, der Abzug wird neu erzeugt.

## Am PC ausprobieren und testen

Braucht nur Node.js 22 oder neuer. Im Testmodus wird nichts gedruckt und keine Mail verschickt.

```
cd backend
npm install
npm test          # alle Tests: Druck gegen einen nachgebauten Drucker, Anmeldung, Angriffstests gegen den laufenden Server
npm run dev       # Testmodus auf http://localhost:3000
```

Für die Verwaltung im Testmodus vorher ein Notfall-Passwort setzen: `npm run hash-password`, den Hash als Umgebungsvariable `FOTOBOX_EMERGENCY_HASH` setzen, dazu `FOTOBOX_PUBLIC_URL=http://localhost:3000`.

## Alternative: Raspberry Pi ohne Container

```
git clone https://github.com/containerguy/fotobox.git
cd fotobox
bash deploy/install-pi.sh
```

Das Skript installiert Node.js, legt `backend/config.json` aus `deploy/config.example.json` an und richtet den Dienst `fotobox` ein. Geheimnisse stehen in `/etc/fotobox.env`. Logs: `journalctl -u fotobox -f`.

Nur wenn der Drucker nicht per WLAN angesprochen werden kann, gibt es den Weg über CUPS: `"printMode": "cups"` in `config.json` setzen. Dann erscheinen in der Verwaltung zusätzlich die Suche nach USB-Druckern und die CUPS-Warteschlangen. Der CP1500 braucht dafür Gutenprint 5.3.5 oder neuer.

## Sicherheit in Kürze

- Gäste brauchen den Party-Code aus dem QR-Code. Der Code lässt sich neu erzeugen, der Zugang zeitlich begrenzen oder mit einem Klick sperren.
- Limits pro Handy, pro IP und pro Party für Drucke und Mails. Optional werden Drucke von außerhalb des Heimnetzes erst nach Freigabe gedruckt.
- Fotos sind nur über signierte, ablaufende Links erreichbar. Metadaten (EXIF, GPS, Gerätename) werden beim Hochladen entfernt.
- Zu jedem Upload steht die IP-Adresse im internen Protokoll. Sie ist nur in der Verwaltung sichtbar, nie im Foto und nie für Gäste. Hinter dem Nginx Proxy Manager kommt die echte Adresse aus `X-Forwarded-For` (siehe `trustProxy` bzw. `FOTOBOX_TRUST_PROXY`).
- Mailadressen werden nach dem Versand gelöscht und stehen im Protokoll nur gekürzt. IP-Adressen werden nach 7 Tagen gekürzt, Fotos nach 30 Tagen gelöscht, Protokoll, erledigte Druck- und Mailaufträge und Gäste-Geräte, die sich so lange nicht gemeldet haben, nach 90 Tagen (alles einstellbar).
- Das SMTP-Passwort und das Nextcloud-Passwort liegen verschlüsselt in der Datenbank (AES-256-GCM, Schlüssel aus `data/secret.key`). Wer nur die Datenbank oder ein Backup davon hat, kann sie nicht lesen. `secret.key` gehört deshalb nicht ins selbe Backup wie die Datenbank, oder das Backup muss geschützt liegen.
- Der Notfall-Admin gilt ausschließlich im Heimnetz. Von außen zählt seine Anmeldung gar nicht, auch nicht für Fotos und Dateien.
- Helfer sehen keine IP-Adressen. Rate-Limits zählen bei IPv6 pro /64-Netz.
- Admin-Sitzung als HttpOnly-Cookie, dazu Schutz gegen fremde Seitenaufrufe (CSRF) und eine strikte Content-Security-Policy.
- `/api/v1/health` verrät nur, ob der Dienst läuft und ob der Drucker bereit ist, keine Adressen.

## Pipeline und Sicherheitsprüfungen

Bei jedem Push auf `main`, in jedem Pull Request und zusätzlich jeden Montag laufen in GitHub Actions:

| Prüfung | Werkzeug | Scheitert bei |
| --- | --- | --- |
| Tests, Syntax der Web-UI, Angriffstests gegen den laufenden Server | `npm test` | fehlgeschlagenem Test |
| Container bauen und starten | Docker | Image baut nicht, wird nicht `healthy` oder läuft als root |
| Geheimnisse im Repo, ganze Historie | gitleaks | jedem Fund |
| Bekannte Lücken in Node-Paketen | `npm audit`, Signaturprüfung | Stufe „high“ oder höher |
| Code-Analyse | Semgrep | jedem Fund |
| Dockerfile | hadolint | Warnung oder Fehler |
| Schwachstellen im fertigen Image | Grype | Stufe „high“ oder höher, wenn es einen Fix gibt |

Die Stückliste (SBOM) wird in jedem Lauf im Format CycloneDX erzeugt, einmal für die Node-Pakete und einmal für das ganze Image. Sie hängt als Artefakt `sbom` am Lauf „Sicherheit“. Dependabot schlägt wöchentlich Updates für Node-Pakete, das Basis-Image und die Actions vor.

Die Angriffstests (`backend/test/angriff.test.js`) starten die Fotobox als eigenen Prozess und versuchen, was nicht gehen darf: Verwaltung ohne Anmeldung oder als Helfer, fremde Seitenaufrufe (CSRF, CORS), Notfall-Zugang von außen, fremde Fotos, präparierte Uploads (falscher Typ, Bildbombe, Aufnahmedaten), Ausbruch aus dem Fotoordner, umgebaute Links, Skripte, SQL, Mail-Kopfzeilen und das Raten von Codes.

Sicherheitslücken bitte nicht als öffentliches Issue melden, sondern direkt an den Betreiber.

## Noch nicht am echten Gerät geprüft

- **SELPHY CP1500:** Der Druck per IPP ist gegen einen nachgebauten Drucker getestet, noch nicht gegen das echte Gerät. Beim ersten Test darauf achten, ob der Abzug randlos und vollständig ist, ob die Fehlermeldungen des Druckers richtig erkannt werden (unbekannte zeigt die Verwaltung im Wortlaut) und ob der Drucker nach einem Neustart mitten im Druck seine Auftragsliste nennt (siehe „Druck übersteht Neustarts“).
- **Epson ET-2720:** Testdruck über `ipps://` steht aus.
- **Entra ID:** Die Anmeldung lief einmal echt. Nach dem Umstieg auf openid-client 6 und für „Angemeldet ohne Code“ ist sie nur gegen einen nachgebauten Anmeldedienst getestet.
- **Mailversand und Nextcloud:** Nur im Testmodus und gegen nachgebaute Gegenstellen geprüft, noch nicht gegen den echten Mailserver und die echte Nextcloud.
- **Hinter dem Nginx Proxy Manager:** Die Angriffstests laufen direkt gegen die App. Ob der Proxy die Besucher-IP richtig weiterreicht (`FOTOBOX_TRUST_PROXY`), zeigt das Protokoll in der Verwaltung: Dort muss bei Zugriffen von außen die öffentliche Adresse stehen, nicht die des Proxys.
