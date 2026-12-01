# Sign-in with Microsoft Entra ID

Admins and helpers can sign in with Microsoft Entra ID (formerly Azure AD). Other providers such as Keycloak or Authentik work too, see [Sign-in (OpenID Connect)](OpenID-Connect). Guests never sign in; they use the party code or the QR code.

Photobox is a public client with PKCE. There is **no client secret**.

## App registration

1. In the Entra admin center, create an app registration.
2. Platform **"Mobile and desktop applications"**, redirect URI: `https://photobox.example.org/api/v1/auth/callback` (your `PHOTOBOX_PUBLIC_URL` plus `/api/v1/auth/callback`).
3. Create two **app roles**: `Photobox.Admin` and `Photobox.Helper` (allowed member types: users/groups). Other values can be set in the admin area.
4. Under **Enterprise applications**, open the app, set **"Assignment required"** to yes and assign the roles to the users.
5. Optional claims in the ID token: `email`, `preferred_username`.
6. In the admin area under **Settings → Sign-in**, choose "Microsoft Entra ID" and enter the tenant ID and the application (client) ID. Alternatively put them into `.env`; then they are fixed there:
   ```
   PHOTOBOX_OIDC_TENANT=<directory (tenant) id>
   PHOTOBOX_OIDC_CLIENT_ID=<application (client) id>
   ```

If Entra reports the error `AADSTS7000218`, set **"Allow public client flows"** to yes.

## Roles

| Role | May do |
| --- | --- |
| Admin | everything |
| Helper | see the overview and the photos, reprint, see the print queue. Helpers see no IP addresses |

Users without one of the two roles are refused. Sign-ins are only accepted from the configured tenant.

A sign-in lasts 12 hours or until signing out. While signed in, the device needs no party code or pairing code (see [Configuration](Configuration#signed-in-without-a-code)).

## Emergency access

For when Microsoft cannot be reached. The emergency access only works from the networks in `PHOTOBOX_LAN_NETWORKS` and is off without a hash. From outside, its session does not count at all, not even for photos and files.

```
docker compose run --rm photobox node src/tools/hash-password.js
```

Put the hash into `.env` as `PHOTOBOX_EMERGENCY_HASH`, in single quotes. Wrong passwords are throttled.

## Without Entra ID

Use another provider (see [Sign-in (OpenID Connect)](OpenID-Connect)), or switch sign-in off under **Settings → Integrations** (or `PHOTOBOX_OIDC_ENABLED=0`). Then only the emergency access from the home network leads into the admin area.
