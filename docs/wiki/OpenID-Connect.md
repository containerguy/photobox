# Sign-in with OpenID Connect

Admins and helpers sign in via OpenID Connect. Guests never sign in; they use the party code or the QR code.

Two providers are built in:

- **Microsoft Entra ID**: see [Entra ID](Entra).
- **OpenID Connect (generic)**: any standard provider such as Keycloak, Authentik, Authelia, Zitadel, Kanidm, Pocket ID or Google. Described on this page.

Both are set up in the admin area under **Settings → Sign-in** and switched on or off under **Settings → Integrations**. Nothing has to go into `.env`.

![Sign-in settings](images/sign-in-settings.png)

## How it works

- Authorization code flow with **PKCE** (S256), `state` and `nonce`. The ID token signature is checked against the keys of the provider.
- Public client without a secret, or a **confidential client** with a client secret. The secret is stored encrypted in the database and never shown again.
- The role comes from one claim: admins have the admin value in it, helpers the helper value. Everybody else is refused.
- If the ID token has no such claim, the Photobox asks the userinfo endpoint.
- Signing out also ends the session at the provider when it offers an `end_session_endpoint`.

## Settings

| Field | Meaning |
| --- | --- |
| Issuer URL | The issuer of the provider, e.g. `https://id.example.org/realms/photobox`. The Photobox reads `/.well-known/openid-configuration` below it. https only |
| Client ID | The client (application) created at the provider |
| Client secret | Only for a confidential client. Empty = public client |
| Scopes | Default `openid profile email`. Add `groups` or `roles` if your provider needs a scope for them |
| Claim with roles or groups | Name of the claim, default `groups`. Nested claims with a dot, e.g. `realm_access.roles` |
| Value for admin / helper | The group or role names, e.g. `photobox-admin` and `photobox-helper` |
| Name on the sign-in button | E.g. `Keycloak`. The sign-in page shows "Sign in with Keycloak" |

At the provider, enter the **redirect URI** shown in the settings: your public address plus `/api/v1/auth/callback`. "Save and test" checks that the provider can be reached and speaks OpenID Connect.

![Sign-in page](images/sign-in-page.png)

## Examples

### Keycloak

1. Clients → Create client, type OpenID Connect, client ID `photobox`.
2. Client authentication off (public) or on (confidential, then copy the secret from "Credentials").
3. Valid redirect URI: `https://photobox.example.org/api/v1/auth/callback`. Post logout redirect URI: `https://photobox.example.org/`.
4. Realm roles `photobox-admin` and `photobox-helper`, assign them to users.
5. In the Photobox: issuer `https://keycloak.example.org/realms/<realm>`, claim `realm_access.roles`.

### Authentik

1. Applications → Create with provider "OAuth2/OpenID Provider", client type public or confidential.
2. Redirect URI as above.
3. Groups `photobox-admin` and `photobox-helper`, add the users.
4. In the Photobox: issuer `https://authentik.example.org/application/o/<slug>/`, claim `groups`.

### Authelia

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: photobox
        public: true
        require_pkce: true
        pkce_challenge_method: S256
        redirect_uris: ['https://photobox.example.org/api/v1/auth/callback']
        scopes: ['openid', 'profile', 'email', 'groups']
```

In the Photobox: issuer `https://auth.example.org`, scopes `openid profile email groups`, claim `groups`.

## Setting it via environment variables

All fields can also be fixed in `.env`. Fixed fields are greyed out in the admin area.

| Variable | Field |
| --- | --- |
| `PHOTOBOX_OIDC_PROVIDER` | `entra` or `oidc` |
| `PHOTOBOX_OIDC_ISSUER` | Issuer URL |
| `PHOTOBOX_OIDC_CLIENT_ID` | Client ID |
| `PHOTOBOX_OIDC_CLIENT_SECRET` | Client secret |
| `PHOTOBOX_OIDC_SCOPES` | Scopes |
| `PHOTOBOX_OIDC_ROLE_CLAIM` | Claim with roles or groups |
| `PHOTOBOX_OIDC_ADMIN_ROLE`, `PHOTOBOX_OIDC_HELPER_ROLE` | Values for admin and helper |
| `PHOTOBOX_OIDC_LABEL` | Name on the sign-in button |
| `PHOTOBOX_OIDC_TENANT` | Entra ID only: tenant ID (sets the provider to `entra`) |
| `PHOTOBOX_OIDC_ENABLED` | `0` or `1`: fixes the on/off switch |

## Not locking yourself out

Sign-in cannot be switched off or emptied while no emergency admin exists, because then nobody could reach the admin area any more. See [Entra ID](Entra#emergency-access) for the emergency access.
