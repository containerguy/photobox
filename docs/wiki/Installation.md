# Installation

Photobox needs a server in the same network as the printer, a reverse proxy with HTTPS and a tablet for the box. The camera in the browser only works over HTTPS, so use the HTTPS address in the home network too.

## Ready-made image

The image `ghcr.io/containerguy/photobox` is built for amd64 and arm64:

| Tag | Content |
| --- | --- |
| `:latest` | the newest release |
| `:2`, `:2.1`, `:2.1.0` | a release; `:2` and `:2.1` move along with bug fix releases |
| `:edge` | the current state of `main`, not released yet |
| `:sha-<commit>` | exactly one commit |

For a fixed setup, use a version tag such as `:2.1` instead of `:latest`. The [quick start](Quick-start-with-Nginx-Proxy-Manager) uses it together with Nginx Proxy Manager.

## Docker or Podman, built from source

```
git clone https://github.com/containerguy/photobox.git
cd photobox
cp .env.example .env        # check the values, see Configuration
docker compose up -d --build      # or: podman compose up -d --build
```

The container runs as a normal user (`node`, UID 1000), needs no devices, no USB and no special privileges, and works with a read-only file system. This also applies to rootless Podman.

| What | Value |
| --- | --- |
| Service in `docker-compose.yml` | `photobox` (container `photobox`, image `photobox:latest`) |
| Port | `3000` (HTTP only, TLS is done by the reverse proxy) |
| Data | volume `photobox-data` under `/data` (database, photos, key) |
| Health | `GET /api/v1/health`, also the image's `HEALTHCHECK` |
| Network | the container must reach the printer on port 631 |

Back up the volume `photobox-data`. Update with `git pull && docker compose up -d --build`.

After the first start, open the link with the setup code from the log (`docker logs photobox 2>&1 | grep -A1 Setup`) and follow the [First-use setup](First-use-setup).

All settings are described under [Configuration](Configuration). Secrets only go into `.env`, which is neither in the repository nor in the image.

### Upgrading from Fotobox

Until December 2026 the project was called Fotobox. Existing installations keep working after the update:

- `FOTOBOX_*` variables are still read (a warning in the log lists them). Rename them to `PHOTOBOX_*` when convenient; if both are set, `PHOTOBOX_*` wins.
- An existing `fotobox.db` in the data folder is used as is.
- The Entra app roles `Fotobox.Admin` and `Fotobox.Helfer` still count.
- Paired tablets and guest phones keep their pairing.
- Raspberry Pi: running `deploy/install-pi.sh` again copies `/etc/fotobox.env` to `/etc/photobox.env` and replaces the service `fotobox` with `photobox`.
- **Docker Compose: the service and volume are now called `photobox` and `photobox-data`.** Before updating, find the old volume with `docker volume ls` (for example `photobox_fotobox-data`; Compose puts the project folder name in front). Point the new volume at it in `docker-compose.yml`:

  ```yaml
  volumes:
    photobox-data:
      name: photobox_fotobox-data   # the name shown by docker volume ls
      external: true
  ```

  Then update with `docker compose up -d --build --remove-orphans`, so the old container `fotobox` is removed and frees port 3000. Without this step the update starts with an empty volume (the old one is kept and nothing is lost).

## Reverse proxy

For a complete setup with Nginx Proxy Manager and Let's Encrypt in one compose file, see [Quick start with Nginx Proxy Manager](Quick-start-with-Nginx-Proxy-Manager).

Any reverse proxy works. Example for Nginx Proxy Manager:

- Domain: `photobox.example.org`
- Scheme `http`, forward hostname/IP: address of the server, port `3000`
- "Block Common Exploits" on
- SSL: certificate from Let's Encrypt, "Force SSL", "HTTP/2" and "HSTS" on
- Under "Advanced":
  ```
  client_max_body_size 15m;
  ```

Set `PHOTOBOX_TRUST_PROXY` to the IP of the proxy so that the log shows the real visitor address. Check it in the admin log: requests from outside must show the public address, not the proxy's.

## Raspberry Pi without a container

```
git clone https://github.com/containerguy/photobox.git
cd photobox
bash deploy/install-pi.sh
```

The script installs Node.js, creates `backend/config.json` from `deploy/config.example.json` and sets up the service `photobox`. Secrets live in `/etc/photobox.env`. Logs: `journalctl -u photobox -f`.

## Trying it on a PC

You only need Node.js 22 or newer. In dry-run mode nothing is printed and no mail is sent.

```
cd backend
npm install
npm test          # all tests: printing against a simulated printer, sign-in, attack tests against the running server
npm run dev       # dry run on http://localhost:3000
```

For the admin area in dry-run mode, set `PHOTOBOX_PUBLIC_URL=http://localhost:3000` and open the installer link from the console output. There you set a local admin password ([First-use setup](First-use-setup)).

To test printing without a real printer, start `node backend/src/tools/fake-printer.js 8631` and set `PHOTOBOX_PRINTER_URI=ipp://127.0.0.1:8631/ipp/print`.

## Addresses

| Address | For whom |
| --- | --- |
| `/` | Start page, entering the party code |
| `/#/p/<code>` | Guest phone, contained in the QR code of the poster |
| `/#/box` | Tablet of the photo box (pair once) |
| `/#/anmelden` | Sign-in for admins and helpers |
| `/#/admin` | Admin area |
| `/api/v1/health` | Health for monitoring, no sign-in |
| `/api/v1/openapi.json` | API description |

Some route names are German for historical reasons and stay that way.

## The first party

1. Sign in. Under "Settings" (section "Mail"), enter the mail server (SMTP server, sender, user) and send a test mail.
2. Under "Printers", enter the address of the printer, make a test print and reset the paper and ink counters. See [Printers](Printers).
3. Under "Party & poster", set name and date. Optionally enter the guest Wi-Fi in the settings; then the poster shows two QR codes. "With Wi-Fi" and "Without Wi-Fi" at the top switch the Wi-Fi part for preview and print. Print the poster.
4. Under "Devices", create a pairing code. Open `/#/box` on the tablet, type the code, allow the camera. "Add to Home Screen" runs the box in full screen.
5. On an iPad, turn on "Guided Access" so nobody leaves the app, and switch off auto-lock.
