# FAQ

## Which printer do I need?

A printer that is on the network, supports AirPrint or IPP and accepts JPEG. Photobox is built around the Canon SELPHY CP1500 (postcard 100 × 148 mm). Inkjets work too, see [Printers](Printers).

## Which tablet works as the box?

Any tablet with a current browser and a camera. It was developed with an iPad mini. Open `/#/box`, pair it with a code from "Devices" and add it to the home screen. On an iPad, "Guided Access" keeps guests inside the app.

## The camera does not start.

The browser only allows the camera over HTTPS. Use the HTTPS address of your reverse proxy, also in the home network.

## How do I switch the language?

The web UI follows the browser language. At the bottom of every page there is a language switch; the choice is remembered on the device. Texts the server writes itself (warning mails, test print, default legal templates when no language is requested) follow the language set in the admin area under Settings → Look & language (starting value `PHOTOBOX_LANG`).

## How do I add a language?

Copy `frontend/i18n/en.json` to `frontend/i18n/<code>.json`, translate the values, add the code to `LANGUAGES` in `frontend/js/i18n.js` and add the file to the cache list in `frontend/sw.js`. The `server` section maps English API messages to your language; English is the fallback for anything missing.

## Can I use Photobox without Entra ID?

Yes. Use any OpenID Connect provider such as Keycloak, Authentik or Authelia, see [Sign-in (OpenID Connect)](OpenID-Connect). Or switch sign-in off and use the emergency access from the home network, see [Entra ID](Entra#without-entra-id).

## Where are the photos?

In the data folder (`/data` in the container, volume `photobox-data`): the original without banner, the print with banner and a thumbnail per photo, plus the SQLite database. In the admin area all photos of a party can be downloaded as ZIP. Optionally they are backed up to a [Nextcloud](Nextcloud) or an [S3 storage](S3).

## Can I change the banner of a photo afterwards?

Yes. Under "Photos", the admin can "Change banner" (another design, format, text, crop) or "Remove banner" for every photo. The original is always kept without banner and the print is re-rendered from it. Reprints, mails and downloads then use the new version.

## Uploading a photo takes long. Where is the time spent?

The browser (guest phone and box) shrinks every photo to at most 2048 pixels before uploading it (usually well under 1 MB). The answer to the upload carries a `Server-Timing` header: `recv` is the time the server waited for the image, `proc` the time it needed for the original, the print and the thumbnail. In Safari or Chrome you find it in the developer tools under Network, request `photos`, "Timing". If both values are small but the upload still takes long, the time is lost on the way: mobile network, WLAN or the reverse proxy. The Nextcloud backup and printing run in the background and never slow down the upload.

## May I use Photobox for my business?

Not under the free license. Photobox is free for noncommercial use (PolyForm Noncommercial 1.0.0). For commercial use, for example renting out a photo box or using it at paid events, see [COMMERCIAL.md](https://github.com/containerguy/photobox/blob/main/COMMERCIAL.md).

## Known limitations

- **SELPHY CP1500:** printing via IPP is tested against a simulated printer, not yet against the real device. On the first real test, check whether the print is borderless and complete, whether the printer's error messages are recognized (unknown ones are shown verbatim in the admin area) and whether the printer lists its jobs after a restart in the middle of printing.
- **Epson ET-2720:** a test print over `ipps://` is still pending.
- **Entra ID:** sign-in worked against the real service once; since the switch to openid-client 6 it is only tested against a simulated identity provider.
- **Mail, Nextcloud and S3:** only tested in dry-run mode and against simulated counterparts.
- **Dates** on the banner and poster use the format `DD.MM.YYYY`.
