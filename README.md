# Photobox

A self-hosted photo booth for parties. A tablet shows the live camera image with a countdown, a photo printer such as the Canon SELPHY CP1500 prints right away, and guests get their photo on their phone via QR code or by mail. With a QR code on a poster, guests can also take and print photos with their own phones.

The web UI is available in English and German. It follows the browser language and can be switched at the bottom of every page.

## Screenshots

| Box view on the tablet | After the countdown |
| --- | --- |
| ![Box view: live camera image with the party banner](docs/wiki/images/box-live.png) | ![Box view: print, mail and QR code](docs/wiki/images/box-result.png) |

| Guest page on a phone | Admin overview |
| --- | --- |
| ![Guest page: start and result](docs/wiki/images/guest.png) | ![Admin overview with print queue and latest photos](docs/wiki/images/admin-overview.png) |

More in the [wiki](https://github.com/containerguy/photobox/wiki/Screenshots).

## Features

- **Box view** for a tablet: live image in the format of the print, countdown, designs, print, QR code, mail
- **Guest page** on the guests' own phones, opened via party code or QR code
- **Printing via IPP** straight to the printer over Wi-Fi, no driver and no CUPS; several printers, paper and ink counters, printer errors in plain text, printing survives restarts
- **Designs** for the banner on the print, crop and zoom, change the banner of saved photos later
- **Admin area** with sign-in via Microsoft Entra ID or any OpenID Connect provider (roles admin and helper) and an emergency access from the home network
- **Integrations** such as sign-in, cloud backup, printing and mail can be switched on and off in the admin area
- **Cloud backup** of the originals to Nextcloud or any S3 storage
- **Privacy built in:** metadata removed, signed and expiring links, configurable retention, no tracking, no third-party resources
- **Hardened:** runs as a non-root, read-only container; attack tests, secret scanning, SAST, dependency and image scans in CI

## Quick start

**With Nginx Proxy Manager and Let's Encrypt** (ready-made image for amd64 and arm64, HTTPS in a few minutes): see [Quick start with Nginx Proxy Manager](https://github.com/containerguy/photobox/wiki/Quick-start-with-Nginx-Proxy-Manager).

```
mkdir photobox && cd photobox
curl -fsSLO https://raw.githubusercontent.com/containerguy/photobox/main/deploy/npm/docker-compose.yml
docker compose up -d        # no .env needed, the first-use setup asks for everything
```

**Built from source:**

```
git clone https://github.com/containerguy/photobox.git
cd photobox
cp .env.example .env        # check the values
docker compose up -d --build      # or: podman compose up -d --build
```

Then put a reverse proxy with HTTPS in front of port 3000. The camera in the browser only works over HTTPS.

At the first start the log shows a link with a one-time setup code (`docker logs photobox 2>&1 | grep -A1 Setup`). It opens the [first-use setup](https://github.com/containerguy/photobox/wiki/First-use-setup): language, party name, admin access and the features you need.

![First-use setup: admin access](docs/wiki/images/setup-access.png)

To try it on a PC without printer and mail:

```
cd backend
npm install
npm test
npm run dev       # dry run on http://localhost:3000
```

## Documentation

Everything else is in the [wiki](https://github.com/containerguy/photobox/wiki):

- [Screenshots](https://github.com/containerguy/photobox/wiki/Screenshots): box, guest page and admin area
- [Quick start with Nginx Proxy Manager](https://github.com/containerguy/photobox/wiki/Quick-start-with-Nginx-Proxy-Manager): ready-made image, HTTPS with Let's Encrypt
- [First-use setup](https://github.com/containerguy/photobox/wiki/First-use-setup): the installer at the first start
- [Installation](https://github.com/containerguy/photobox/wiki/Installation): Docker or Podman, reverse proxy, Raspberry Pi, first party
- [Configuration](https://github.com/containerguy/photobox/wiki/Configuration): environment variables and admin settings
- [Printers](https://github.com/containerguy/photobox/wiki/Printers): SELPHY via Wi-Fi, more printers, ipps, CUPS
- [Sign-in (OpenID Connect)](https://github.com/containerguy/photobox/wiki/OpenID-Connect): Keycloak, Authentik, Authelia and others
- [Entra ID](https://github.com/containerguy/photobox/wiki/Entra): app registration, roles, emergency access
- [Nextcloud](https://github.com/containerguy/photobox/wiki/Nextcloud) and [S3](https://github.com/containerguy/photobox/wiki/S3): backing up photos
- [Security](https://github.com/containerguy/photobox/wiki/Security): how guests, photos and the admin area are protected
- [FAQ](https://github.com/containerguy/photobox/wiki/FAQ)

The wiki pages live in [`docs/wiki/`](docs/wiki) and are copied to the wiki automatically.

## Repository layout

| Folder | Content |
| --- | --- |
| `backend/` | REST API (Node.js, Express, SQLite). Printing, mail, roles and sign-in. Serves the web UI too. API description at `/api/v1/openapi.json` |
| `frontend/` | Web UI without a build step. One app with views per role: guest, box, helper, admin. Texts in `frontend/i18n/` |
| `Dockerfile`, `docker-compose.yml` | Running as a container (recommended) |
| `deploy/npm/` | Compose file with the ready-made image and Nginx Proxy Manager |
| `deploy/` | Alternative without a container: install script and systemd service for a Raspberry Pi |
| `docs/wiki/` | The wiki pages |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: see [SECURITY.md](SECURITY.md).

## License

Photobox is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for any noncommercial purpose, for example private parties, clubs, schools or charities.

**Commercial use needs a separate license**, for example renting out a photo box, using it at paid events or selling it. See [COMMERCIAL.md](COMMERCIAL.md).

The fonts in `backend/fonts/` keep their own licenses (SIL Open Font License 1.1 and Apache License 2.0), see [backend/fonts/README.md](backend/fonts/README.md). Third-party packages keep their licenses as well.
