# Configuration

Photobox has three layers of settings:

1. **Environment variables** (in `.env` for Docker/Podman, `/etc/photobox.env` on a Raspberry Pi). They win over everything else. Secrets belong here.
2. **`backend/config.json`** (optional, mainly for the Raspberry Pi setup). Example: `deploy/config.example.json`.
3. **Admin settings** in the web UI under "Settings". They are stored in the database.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `PHOTOBOX_PUBLIC_URL` | Public address, for example `https://photobox.example.org`. Used for QR codes, the sign-in redirect and mails. Optional: also settable in the [First-use setup](First-use-setup) and under Settings, Server |
| `PHOTOBOX_LANG` | Starting value for the language of texts the server writes without a user: warning mails, the test print, the default legal templates. `en` (default) or `de`. Change it later in the admin area under Settings → Look & language. The web UI follows each visitor's browser language |
| `PHOTOBOX_TZ` | Time zone for the automatic party date, default `Europe/Berlin`. Optional: also settable in the [First-use setup](First-use-setup) and under Settings, Server |
| `PHOTOBOX_PORT`, `PHOTOBOX_HOST` | Port and address the backend listens on (default `3000`, `0.0.0.0`) |
| `PHOTOBOX_TRUST_PROXY` | Which proxies may report the real visitor IP, ideally only the IP of the reverse proxy. Optional: also settable in the [First-use setup](First-use-setup) and under Settings, Server |
| `PHOTOBOX_LAN_NETWORKS` | Networks that count as the home network, comma-separated. Default: all private networks. Narrow it down in a DMZ. Optional: also settable in the [First-use setup](First-use-setup) and under Settings, Server |
| `PHOTOBOX_OIDC_*` | Optional: fixes sign-in fields that are otherwise set in the admin area, see [Sign-in (OpenID Connect)](OpenID-Connect#setting-it-via-environment-variables). `PHOTOBOX_OIDC_ENABLED=0` switches it off |
| `PHOTOBOX_OIDC_CLIENT_SECRET` | Secret, optional: client secret for a confidential OIDC client |
| `PHOTOBOX_PRINTER_URI` | Address of a printer (`ipp://` or `ipps://`) that is added at start. It is active as long as no other printer is chosen in the admin area |
| `PHOTOBOX_PRINT_MODE` | `ipp` (default, straight to the printer) or `cups` (only without a container, see [Printers](Printers)) |
| `PHOTOBOX_DATA_DIR` | Data folder, `/data` in the image |
| `PHOTOBOX_SMTP_PASS` | Secret: SMTP password |
| `PHOTOBOX_S3_SECRET_KEY` | Secret, optional: secret key for the S3 backup. Without it the key entered in the admin area is stored encrypted in the database |
| `PHOTOBOX_NEXTCLOUD_PASS` | Secret, optional: app password for the Nextcloud backup. Without it the password entered in the admin area is stored encrypted in the database |
| `PHOTOBOX_EMERGENCY_HASH` | Secret: hash of the emergency password, switches the emergency access on. Without it, the password can be set in the [First-use setup](First-use-setup) or under Settings, Sign-in |
| `PHOTOBOX_SETUP` | `0` skips the [First-use setup](First-use-setup) on a new installation (for automated deployments) |
| `PHOTOBOX_DRY_RUN=1` | Dry run without real printing and without sending mail |
| `PHOTOBOX_CONFIG` | Path of `config.json`, default `backend/config.json` |

Secrets only go into `.env`. The file is neither in the repository nor in the image. Put a hash with `$` characters in single quotes.

## config.json

```json
{
  "port": 3000,
  "publicUrl": "https://photobox.example.org",
  "trustProxy": "loopback, uniquelocal",
  "oidc": {
    "enabled": true,
    "tenantId": "00000000-0000-0000-0000-000000000000",
    "clientId": "00000000-0000-0000-0000-000000000000",
    "adminRole": "Photobox.Admin",
    "helperRole": "Photobox.Helper"
  },
  "emergencyAdmin": { "enabled": false, "passwordHash": "" },
  "printMode": "ipp",
  "printerHost": "",
  "corsOrigins": []
}
```

`adminRole` and `helperRole` are the values of the app roles in Entra ID. The defaults are kept for existing installations; you can use any role values you like.

## Admin settings

The settings are grouped into sections: Integrations, Sign-in, Guests & Wi-Fi, Print & printing, Look, Mail, Storage & data, Cloud backup and Legal. "Save" always stores all sections at once.

### Integrations

![Integrations](images/integrations.png)

One list with every feature and integration that can be switched on and off. A switch takes effect right away, independent of "Save". Switching off keeps the configuration, so switching back on needs no new setup.

| Integration | Off means |
|---|---|
| Sign-in | Nobody signs in via the identity provider. |
| Cloud backup | No new uploads; the queue waits. Nextcloud or S3, see [Nextcloud](Nextcloud) and [S3](S3). |
| Printing | Guests, box and admin cannot start print jobs. Jobs already in the queue still print. |
| Photos by mail | Guests, box and admin cannot send photos. Warning mails to the admin still go out. |
| Box view | Paired tablets only show a notice; the guest page keeps working. |

The badge shows "not set up" when an integration is on but its configuration is missing. "Set up" jumps to the matching section.

### Sign-in

Microsoft Entra ID or any OpenID Connect provider, see [Sign-in (OpenID Connect)](OpenID-Connect).

### Guests & Wi-Fi

- Limits per print job, per guest phone and per party for prints and mails, and recipients per mail. The box on the tablet has no print limit.
- Optionally, print jobs from guest phones outside the home network are only printed after approval.
- **Box view:** switched in the Integrations section. Off, it disappears from the start page; paired tablets show only a notice within a minute and can no longer take, print or send photos. The pairing is kept, the guest page keeps working.
- **Guest Wi-Fi** for the QR poster.

### Print & printing

- The text on the banner: `{party}` and `{date}` are replaced (`{datum}` still works).
- Which designs guests may choose, the default design, landscape or portrait or free choice. In portrait, the file for the printer is rotated automatically.
- The banner shows "name and date" or only the date. The admin sets the default and can let guests choose.
- The box shows the camera image in the format of the print, including the banner. What is inside the frame ends up on paper. After taking the photo, it can be moved and zoomed under "Design and crop". The original is kept and the print is re-rendered.

### Look

Five themes (Standard, Terminal, Night, Light, Stand) and a free accent color. They apply to the guest page, the box and the admin area, not to the print. Text colors are calculated so they stay readable. No fonts or files are loaded from outside.

**Defaults per look.** Each look (Standard, Night, Fan stand, …) has its own defaults under Look: the design on the print and an own logo. When you switch the look and save, its defaults apply right away, for example "Fan stand" with the "Scarf" design and your club logo, or a Christmas event with a Christmas banner. "As under Print & printing" keeps the general default design. A default design that is not among the allowed designs is ignored. "Fan stand" comes with "Scarf" as its default.

**Own logo.** In the defaults of a look you can upload a logo (PNG, JPEG or WebP, at most 3 MB; a PNG with a transparent background works best). It replaces the camera symbol in the header and fills the logo slot of the fan designs "Scarf" and "Stadium" (red, black and white), as long as that look is active. Without a logo these designs show neutral shapes. Logos are stored re-encoded as PNG in the data folder (`logos/<look>.png`) and never leave your installation. A single logo from an older version (`logo.png`) becomes the logo of the look that is active at the first start after the update. Photobox ships no club or brand logos: only upload logos you are allowed to use.

### Automatic party date

If a party has no fixed date (field under "Party & poster" empty), the poster, banner and mail show the current date. Until 5 am the previous day still counts: if the party starts on 3 December at 8 pm, photos taken at 11 pm and at 4 am both carry 3 December. The hour is configurable; the computation uses `PHOTOBOX_TZ`. A print keeps the date it was taken, even when it is re-rendered later.

### Storage & data

- Photos are deleted after 30 days, IP addresses in the log are shortened after 7 days, and the log, finished print and mail jobs and guest devices that have not been seen for that long are deleted after 90 days. All periods are configurable, 0 means never.
- **Disk space warning:** every 10 minutes Photobox checks the free space of the data folder. Below 15 % free the admin gets a mail, below 5 % a second, urgent one. There is one mail per level; the next one only after the space was freed again. The overview shows a notice meanwhile. This needs working mail settings.

### Legal

The footer of every page links to `/#/impressum` (legal notice) and `/#/datenschutz` (privacy policy). Maintain the texts as plain text: lines starting with `# ` become headings, an empty line separates paragraphs. The legal notice has a template with placeholders in square brackets. If the privacy policy stays empty, Photobox shows a template that matches the current settings (retention periods, cloud backup, sign-in service), in the visitor's language. The templates are a starting point, not legal advice.

## Party & poster

- Name, date and the time window of the guest access. Guest access can be locked with one click, and the party code can be regenerated.
- **Fixed code:** a permanent code that always leads to the currently active party, so the poster does not need to be printed again for every party. Without a running party or with locked guest access, guests see "No party is running right now". At the top of the page you choose whether the poster shows the fixed code or the code of the party. "Create new fixed code" makes the old one invalid. The party code keeps working.

## Signed in without a code

Signed-in admins and helpers need neither a party code nor a pairing code on their device: the guest page and the box view open directly. This applies exactly as long as the sign-in (12 hours or until signing out) and only in this browser. No limits apply to them, and they get in even with locked guest access. A tablet that should run as a box permanently is still paired with a pairing code.
