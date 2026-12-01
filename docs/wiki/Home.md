# Photobox

Photobox turns a tablet and a photo printer into a photo booth for parties. Guests take a photo at the box (live image with countdown), print it right away, get it on their phone via QR code or by mail. With a QR code on a poster, guests can also take and print photos with their own phones.

Photobox runs as a small Node.js server with SQLite in a container or on a Raspberry Pi. The web UI needs no app store and no build step.

![Box view on a tablet: live image with the party banner](images/box-live.png)

| Guest phone | Admin area |
| --- | --- |
| ![Guest page on a phone](images/guest.png) | ![Admin overview](images/admin-overview.png) |

More pictures under [Screenshots](Screenshots).

## Features

- **Box view** for a tablet: live camera image in the format of the print, countdown, design choice, print, QR code, mail.
- **Guest page** on the guests' own phones, opened via party code or QR code. An optional name per guest, never required.
- **Printing via IPP** straight to the printer over Wi-Fi, no driver and no CUPS needed. Tested against a Canon SELPHY CP1500; other IPP or AirPrint printers that accept JPEG work too. Several printers, paper and ink counters, printer errors shown in plain text. See [Printers](Printers).
- **Designs** for the banner on the print: simple, modern and for occasions (birthday, wedding, Christmas, New Year's Eve, Halloween). Crop and zoom after taking the photo. The admin can change or remove the banner of saved photos later.
- **Admin area** with overview, photos, log, devices, printers, party and poster, settings. Sign-in via Microsoft Entra ID with the roles admin and helper, plus an emergency access from the home network. See [Entra ID](Entra).
- **Cloud backup** of the original photos without banner to Nextcloud or S3. See [Nextcloud](Nextcloud) and [S3](S3).
- **Limits** per phone and per party, optional approval for prints from outside the home network.
- **Privacy:** metadata is removed, photos are only reachable via signed, expiring links, IP addresses are shortened and photos deleted after configurable periods. No tracking, no third-party resources. Templates for a legal notice and a privacy policy.
- **Languages:** the web UI is in English and German. It follows the browser language and can be switched at the bottom of every page.

## Pages

- [Screenshots](Screenshots): box, guest page and admin area
- [Quick start with Nginx Proxy Manager](Quick-start-with-Nginx-Proxy-Manager): ready-made image, HTTPS with Let's Encrypt, in a few minutes
- [Installation](Installation): Docker or Podman, reverse proxy, Raspberry Pi, first party
- [First-use setup](First-use-setup): the installer at the first start, with the setup code from the log
- [Configuration](Configuration): environment variables, `config.json`, admin settings
- [Printers](Printers): SELPHY via Wi-Fi, more printers, ipps, CUPS
- [Entra ID](Entra): app registration, roles, emergency access
- [Nextcloud](Nextcloud) and [S3](S3): backing up photos
- [Security](Security): how guests, photos and the admin area are protected
- [FAQ](FAQ): common questions and known limitations

## License

Photobox is free for noncommercial use under the PolyForm Noncommercial License 1.0.0. Commercial use needs a separate license, see [COMMERCIAL.md](https://github.com/containerguy/photobox/blob/main/COMMERCIAL.md).
