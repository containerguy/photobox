# First-use setup

A new installation asks once for the most important settings in the browser. You don't need a `.env` file, a config file or a password hash: everything is stored in the app (secrets encrypted) and can be changed later in the admin area.

## Open the installer

At the first start, the server writes a one-time setup code to its log, together with a ready-made link:

```
docker logs photobox 2>&1 | grep -A1 Setup      # or: podman logs …, journalctl -u photobox
  Setup: not finished yet. Open https://photobox.example.org/#/setup?code=K7MXQ2RWP9TA
         (or http://<this server>:3000/#/setup?code=K7MXQ2RWP9TA). The code is only shown here.
```

Open the link. Until the setup is finished, the start page also leads to the installer and asks for the code.

The code protects the installer, even if the address is already reachable from the internet: only whoever can read the server log can finish the setup. The code stays the same across restarts (file `setup.code` in the data folder, readable only by the service). It stops working once the setup is finished.

![Installer: enter the setup code](images/setup-code.png)

## Steps

1. **Code**: skipped when you open the link from the log.
2. **Language and party**: language of the admin area, emails and legal texts, and the name of the first party.
3. **Address and network**: public address (for QR codes, mail links and the sign-in; the installer suggests the address you opened it with), home network, trusted proxies and time zone. Stored in `server.json` in the data folder and applied right away. Later: **Settings, Server**.
4. **Admin access**: at least one of these two, otherwise the setup does not finish:
   - a **local admin password** (at least 10 characters). It only works from the home network (`PHOTOBOX_LAN_NETWORKS`) and is the same thing as the emergency access.
   - a **sign-in** through Microsoft Entra ID or any OpenID Connect provider (see [OpenID Connect](OpenID-Connect) and [Entra ID](Entra)). The installer asks for the basic values. Roles, scopes and the connection test are in the admin area afterwards.
5. **Features**: photo booth tablet, printing and email on or off. Optionally the mail server right away.
6. **Printer and cloud backup**, both optional: the printer's IP address with a connection check, and a backup to Nextcloud or S3.
7. **Finish**: shows a summary. From the home network with a local password you are signed in right away. Otherwise you are taken to the sign-in page.

![Installer: address and network](images/setup-server.png)

![Installer: admin access with local password and sign-in](images/setup-access.png)

![Installer: printer and cloud backup](images/setup-extras.png)

![Installer: summary before finishing](images/setup-finish.png)

Everything can be changed later in the admin area. The local admin password is under **Settings, Sign-in**. It can only be removed while a sign-in through an identity provider is set up, so the admin area always stays reachable.

## Existing installations and automated deployments

- An installation that already has photos, log entries or saved settings counts as set up. Updating an existing Photobox never shows the installer.
- With `PHOTOBOX_SETUP=0` the installer is skipped. This is for deployments that set everything through environment variables (`PHOTOBOX_EMERGENCY_HASH`, `PHOTOBOX_OIDC_*`, …).
- Values set through environment variables (`PHOTOBOX_PUBLIC_URL`, `PHOTOBOX_TRUST_PROXY`, `PHOTOBOX_LAN_NETWORKS`, `PHOTOBOX_TZ`, `PHOTOBOX_OIDC_*`, …) always take precedence and appear greyed out. A password from `PHOTOBOX_EMERGENCY_HASH` already counts as admin access in the installer.

## API

- `GET /api/v1/setup` returns `{ pending }`.
- `POST /api/v1/setup/check` with `{ code }` checks the code and returns the starting values.
- `POST /api/v1/setup/printer` with `{ code, host }` checks a printer address.
- `POST /api/v1/setup` with `{ code, password, oidc, language, partyName, features, mail, server, printer, backup }` finishes the setup.

Once the setup is finished, `GET` returns `{ pending: false }` and the two `POST` calls answer `404`. A wrong code gets `403`, and attempts are rate limited.
