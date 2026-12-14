# OIDC setup (Keycloak)

ScanTally talks to your identity provider (IdP) in two ways: the admin console signs users in with the Authorization Code flow (PKCE, confidential client), and external systems call the API with client-credentials tokens. Keycloak is the reference implementation; any standards-compliant provider that can put roles in the token and issue refresh tokens should work. Menu names below follow recent Keycloak versions and may differ slightly in yours.

## Console client

1. Create a client whose ID matches `OIDC_CLIENT_ID`, with **Client authentication** on (confidential) and the standard flow enabled. Copy its secret into the Worker secret `OIDC_CLIENT_SECRET`.
2. Set the valid redirect URI to `<PUBLIC_BASE_URL>/auth/callback`.
3. Create client roles `inventory-member` and `inventory-admin` (names set with `ALLOWED_ROLES` / `ADMIN_ROLES`, see [Roles](#roles)) and assign them to users. Admin implies member. The member role is the gate for the whole console; per-job access (owner, shares, general access) is applied on top of it and never grants more than the role allows, while admins see and manage every job. With `ALLOWED_ROLES` set, users with neither role see "No access".
4. Make sure the roles appear in the **access token**. ScanTally reads roles from the access token, both at login and at every refresh.
5. **Allow refresh tokens for this client.** ScanTally keeps the user signed in, and notices revocations, by refreshing the session at the IdP. The client must be allowed to receive and use refresh tokens (in Keycloak: leave **Use refresh tokens** enabled under the client's advanced OpenID Connect compatibility settings, which is the default). If the IdP returns no refresh token, login fails with `500 config_error` (the Worker log line names the reason).
6. Optional: enable **Revoke Refresh Token** (realm Tokens settings). ScanTally supports refresh-token rotation, and concurrent requests of one session are serialized so only one refresh is sent to the IdP.

## How sessions work, and how fast a revocation takes effect

The browser cookie holds only a random session ID. The session itself, including the IdP refresh and access tokens (AES-GCM encrypted with `TOKEN_ENC_KEY`), lives in the D1 `sessions` table. There is no fixed session lifetime in ScanTally: a session stays valid for as long as refreshing it at the IdP keeps succeeding, so the real limit is your IdP's SSO session settings (in Keycloak: realm **Sessions** → SSO Session Idle / Max).

On every console request ScanTally checks the access token's expiry (with a 30 second buffer). While it is valid the request proceeds with the roles stored in the session. Once it has expired, ScanTally refreshes it:

- **Refresh succeeds**: the new tokens are stored and the user's roles are re-read from the new access token.
- **The IdP rejects the refresh** (`invalid_grant`, e.g. the user was signed out or the session was revoked in the Keycloak admin console): the session is deleted and the request gets a 401, so the browser goes back to the login page.
- **The IdP is unreachable or returns 5xx**: the request gets a 503 (`upstream_unavailable`) and the session is **kept**, so a short IdP outage does not sign everyone out.

This means:

| Event at the IdP | Takes effect in ScanTally |
| --- | --- |
| User signed out / session revoked | At the first request after the access token expires |
| Role removed or added | At the next refresh, i.e. within one access token lifetime |
| Same, for high-risk operations | Immediately (see below) |

**The access token lifetime therefore sets the revocation delay.** We recommend **5 minutes** (Keycloak: realm Tokens → Access Token Lifespan, or the client's advanced settings to override it for this client only). Shorter lifetimes shrink the window but add one IdP round trip per lifetime per active user.

### High-risk operations are checked immediately

Before these operations, ScanTally forces a refresh at the IdP regardless of the access token's expiry. If it fails, the session is deleted and the operation is refused; if the user's roles changed, the role check is repeated against the fresh roles:

- deleting a job
- corrections of a closed job (corrections and voids, accepting or rejecting its late events, and editing its job mappings), and re-freezing
- creating, editing, deleting or importing global mappings, and promoting job mappings to global
- importing the SKU reference list
- changing settings

CSV previews (`dryRun=true`) change nothing and skip the check; the commit does not.

### Logout

Signing out deletes the session, revokes the refresh token at the IdP's `revocation_endpoint` (if the discovery document lists one), and redirects to the `end_session_endpoint` (if listed) with `client_id` and `post_logout_redirect_uri=<PUBLIC_BASE_URL>`. ScanTally stores no ID token, so it sends `client_id` instead of `id_token_hint`. Add `<PUBLIC_BASE_URL>` to the client's **Valid post logout redirect URIs**, otherwise Keycloak refuses the redirect.

### Cleanup

An hourly Cron Trigger (`[triggers]` in `wrangler.example.toml`) deletes only sessions that can no longer be refreshed: those whose refresh token has expired, and those with no known refresh-token expiry that have not been seen for 30 days. A session that can still refresh is never expired by age.

### Not implemented: back-channel logout

OIDC back-channel logout (the IdP notifying ScanTally the moment a session ends) is not implemented; revocation is detected by refreshing, as described above. Because sessions are server-side, it can be added later without changing the data model beyond recording the IdP's `sid`.

## Roles

`ALLOWED_ROLES` (who may use the console), `ADMIN_ROLES` (required) and `API_READ_ROLES` (external API) are comma-separated lists; a token with any one entry matches. They are matched against the **access token**:

- `name` is a **realm role** (`realm_access.roles`); `client-id:name` is a **client role** (`resource_access.<client-id>.roles`). A plain name never matches a client role, and the other way round. Role names must not contain `,`; a realm role whose name contains `:` is indistinguishable from a client role.
- Example for roles that are client roles of the console client: `ALLOWED_ROLES=scantally-console:inventory-member`, `ADMIN_ROLES=scantally-console:inventory-admin`.
- `ALLOWED_ROLES` unset means every logged-in user can use the console (the Worker log says so once); admins always can. `ADMIN_ROLES` has no default: without at least one entry every route returns `500 config_error`.
- `ROLE_MEMBER`, `ROLE_ADMIN`, `ROLE_API_READ`, `API_AUDIENCE` and `OIDC_ROLES_CLAIM` are no longer read. A Worker that still has only the old names fails with `500 config_error` (no `OIDC_AUDIENCE` / `ADMIN_ROLES`).
- Sessions created before the change keep their old role names until the next refresh (up to one access-token lifetime) and may be refused until then.
- The login requests the scopes `openid profile email`.

## External systems (client credentials)

1. Create a service-account client and give it the `inventory-api-read` role (`API_READ_ROLES`).
2. Add an audience mapper so its access tokens carry `aud = OIDC_AUDIENCE`.
3. Fetch tokens with the client-credentials grant and send them as `Authorization: Bearer <token>`. Tokens without the API role get 403.

## Other OIDC providers

Any provider that offers a discovery document, JWKS, the authorization-code flow with PKCE, refresh tokens and Keycloak-style role claims (`realm_access.roles`, `resource_access.<client>.roles`) will do. Point `OIDC_ISSUER` at its issuer URL. A `revocation_endpoint` and `end_session_endpoint` in the discovery document are used at logout when present, and are optional.
