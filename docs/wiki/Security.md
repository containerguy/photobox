# Security

Photobox is meant to be reachable from the internet so guests can use their own phones. This is how it protects guests, photos and the admin area.

## Guests and photos

- Guests need the party code from the QR code. The code can be regenerated, the access limited in time or locked with one click.
- Limits per phone, per IP and per party for prints and mails. Optionally, prints from outside the home network are only printed after approval.
- Photos are only reachable via signed, expiring links. Metadata (EXIF, GPS, device name) is removed on upload.
- Guests never see other guests' photos, jobs or devices.

## Privacy

- For every upload the IP address is stored in the internal log. It is only visible in the admin area, never in the photo and never to guests. Behind a reverse proxy the real address comes from `X-Forwarded-For` (see `PHOTOBOX_TRUST_PROXY`).
- Mail addresses are deleted after sending and appear in the log only shortened. IP addresses are shortened after 7 days, photos deleted after 30 days, the log, finished print and mail jobs and guest devices that have not been seen for that long after 90 days (all configurable).
- Nothing belongs in search engines: the party code is in the address after the `#` (`/#/p/CODE`), which the browser never sends to a server, and it is removed from the address bar and history right after joining. Every response carries `X-Robots-Tag: noindex, nofollow, noarchive` and `Referrer-Policy: no-referrer`, the page the matching `meta` tag. `robots.txt` only blocks `/api/`, because search engines only see a `noindex` on pages they may load.
- No tracking, no advertising, no third-party resources.

## Admin area

- Admin session as an HttpOnly cookie, protection against cross-site requests (CSRF) and a strict Content Security Policy.
- The emergency admin only works from the home network. From outside its sign-in does not count at all.
- Helpers see no IP addresses. Rate limits count per /64 network for IPv6.
- The SMTP password and the Nextcloud password are stored encrypted in the database (AES-256-GCM, key from `data/secret.key`). Someone with only the database or a backup of it cannot read them. Therefore `secret.key` does not belong in the same backup as the database, or the backup must be protected.
- `/api/v1/health` only reveals whether the service runs and whether the printer is ready, no addresses.

## Tests and pipeline

The attack tests (`backend/test/attack.test.js`) start Photobox as a separate process and try what must not work: admin area without sign-in or as a helper, cross-site requests (CSRF, CORS), emergency access from outside, other guests' photos, crafted uploads (wrong type, decompression bomb, capture metadata), escaping the photo folder, rebuilt links, scripts, SQL, mail headers and guessing codes.

On every push to `main`, in every pull request and every Monday, GitHub Actions run:

| Check | Tool | Fails on |
| --- | --- | --- |
| Tests, syntax of the web UI, attack tests against the running server | `npm test` | a failed test |
| Build and start the container | Docker | image does not build, does not become `healthy` or runs as root |
| Secrets in the repository, whole history | gitleaks | any finding |
| Known vulnerabilities in Node packages | `npm audit`, signature check | severity "high" or higher |
| Code analysis | Semgrep | any finding |
| Dockerfile | hadolint | warning or error |
| Vulnerabilities in the finished image | Grype | severity "high" or higher, if a fix exists |

An SBOM in CycloneDX format is created in every run, once for the Node packages and once for the whole image, and attached as artifact `sbom`. Dependabot proposes weekly updates for Node packages, the base image and the actions.

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** in the repository.
