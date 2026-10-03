# ScanTally

ScanTally is an open-source, Cloudflare-hosted web app for barcode-based stocktaking. Staff scan items with keyboard-wedge handheld scanners, admins manage scan jobs from a desktop console, and external systems read the results over a read-only API.

- **Scanner client** (`/s/<token>`): open a job's QR code on a handheld scanner and start scanning. No login; the URL token is the credential. Works offline and syncs later.
- **Admin console** (`/app`): create and manage jobs, map barcodes to SKUs, review unknown barcodes and late events, correct results, export CSV. Sign-in via OIDC.
- **External API** (`/api/v1`): read-only, bearer-token API for syncing job results into another system. Documented in [`openapi/openapi.yaml`](./openapi/openapi.yaml).

## How it works

- Every scan is stored as an immutable event (barcode, quantity, device, scanner name, timestamp). Totals are computed from events; mistakes are fixed by adding `void` or `correction` events, never by editing.
- Several devices can work on the same job at once. Each device is identified by a random ID kept in the browser, and admins can revoke a device.
- Barcodes are normalized on the way in (control and zero-width characters stripped, whitespace trimmed, optional UPC-A → EAN-13 form per job). SKUs are resolved at read time through the barcode mapping table and the imported SKU reference list. Unknown or ambiguous barcodes are reported separately.
- A job is `open`, `paused` or `closed`. Closing a job **freezes** the resolved per-SKU results, so later mapping changes don't alter a finished count; admins can re-freeze explicitly. Jobs can also be archived or deleted (deletions leave a tombstone so external systems can notice).
- Events that arrive after a job was paused or closed are flagged as late and only count once a user accepts them.

## Stack

- Cloudflare Workers ([Hono](https://hono.dev/)) + D1, queried with [Kysely](https://kysely.dev/) (`kysely-d1`)
- Zod for validation; the external API is defined with `@hono/zod-openapi`, and `openapi/openapi.yaml` is generated from the same schemas (`npm run openapi:generate`)
- `jose` for OIDC (Authorization Code + PKCE for the console, bearer/JWKS for external systems)
- Scanner client: vanilla TypeScript bundled to an ES2017 IIFE with esbuild, no framework, targeting the old Android Chrome found on handheld scanners
- Admin console: React + Vite + Chakra UI v3, TanStack Query
- Both UIs are served as Workers Static Assets from the same Worker
- Vitest, with `@cloudflare/vitest-pool-workers` for integration tests against a real local D1/Workers runtime

Business rules live in `src/domain/` as pure functions with no Cloudflare imports.

## Deploying

Prerequisites: Node.js 22+, a Cloudflare account, and an OIDC provider (Keycloak is the reference; any standards-compliant provider that can put roles in the token should work).

```sh
npm install
cp wrangler.example.toml wrangler.toml     # wrangler.toml is git-ignored
npx wrangler d1 create scantally           # put the returned database_id in wrangler.toml
```

Edit `wrangler.toml`: set `PUBLIC_BASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `API_AUDIENCE`, and the role names if you don't use the defaults. Never commit real account IDs, database IDs, domains or IdP details.

Secrets (set with `wrangler secret put <NAME>`; locally, put them in a `.dev.vars` file):

| Secret | Purpose |
| --- | --- |
| `OIDC_CLIENT_SECRET` | Console OIDC confidential-client secret |
| `SESSION_SECRET` | Base64, 32 bytes. Encrypts the console session cookie |
| `TOKEN_ENC_KEY` | Base64, 32 bytes. AES-GCM key used to re-display scanner join tokens |

Generate a key with `openssl rand -base64 32`.

Then build and deploy:

```sh
npm run migrations:apply:remote
npm run build:scanner && npm run build:console
npx wrangler deploy
```

### Automatic deployment

`.github/workflows/deploy.yml` deploys the commit that passed CI on `main` (it waits for the CI workflow to succeed; manual dispatch skips that gate): it builds both UIs, applies D1 migrations, then runs `wrangler deploy`. Because `wrangler.toml` is not committed, the workflow writes it from an environment variable (it holds no secrets). In the `cf-production` environment (Settings → Environments), add:

| Name | Type | Value |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | API token with "Edit Cloudflare Workers" plus D1 Edit permissions |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | Your Cloudflare account ID |
| `WRANGLER_TOML` | Variable | The full contents of your filled-in `wrangler.toml` |

The runtime secrets (`OIDC_CLIENT_SECRET`, `SESSION_SECRET`, `TOKEN_ENC_KEY`) are set once with `wrangler secret put` and persist on the Worker, so CI doesn't need them. The job uses a `cf-production` environment, so you can require reviewer approval for each deploy. Since migrations run before the new code goes live, keep them backward compatible with the previous Worker version.

The `[[ratelimits]]` bindings in `wrangler.example.toml` throttle `/api/scan/*` per client IP (120 requests/minute, and 10/minute for invalid tokens). Cloudflare WAF rate-limiting rules in front are a sensible extra layer. Back up D1 with Time Travel or `wrangler d1 export`.

### OIDC setup

**Console** (confidential client, Authorization Code + PKCE):

1. Create a client with ID `OIDC_CLIENT_ID` and generate a client secret.
2. Set the redirect URI to `<PUBLIC_BASE_URL>/auth/callback`.
3. Create client roles `inventory-member` and `inventory-admin` (names configurable via `ROLE_MEMBER` / `ROLE_ADMIN`) and assign them to users. Admin implies member; users with neither see "No access".
4. Make sure roles appear in the token at the path given by `OIDC_ROLES_CLAIM` (Keycloak default: `resource_access.{client_id}.roles`).

**External systems** (client-credentials):

1. Create a service-account client and give it the `inventory-api-read` role (`ROLE_API_READ`).
2. Add an audience mapper so access tokens carry `aud = API_AUDIENCE`.

### Scanner setup

The scanner must act as a keyboard wedge: keyboard output enabled, **Enter** as the suffix, no prefix. On a Panasonic FZ-N1, enable keyboard output and the Enter suffix in the barcode reader settings, turn off the scanner's own beep if you prefer the web page's sounds, and keep Chrome updated. Open a job's QR code in the console, scan or open the URL on the device, enter a scanner name, and scan. Add the page to the home screen for quick access.

## External API

Authenticate with `Authorization: Bearer <access token>` obtained from your IdP via client-credentials. Errors use `{ "error": { "code", "message" } }`; lists use opaque cursors.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/jobs` | Jobs ordered by `updated_at` (`status`, `updated_since`, `include_archived`, `cursor`, `limit`) |
| `GET /api/v1/jobs/:id` | Job info |
| `GET /api/v1/jobs/:id/summary` | Per-SKU and unknown-barcode totals; `frozen: true` for closed jobs |
| `GET /api/v1/jobs/:id/events` | Raw events, ordered by server receive time |
| `GET /api/v1/deletions?since=` | Tombstones for deleted jobs |
| `GET /api/v1/mappings`, `GET /api/v1/skus` | Barcode mappings and SKU reference list |
| `GET /api/v1/changes?after_seq=` | Raw change log |

Suggested sync loop: poll `/jobs?updated_since=<last sync>` and `/deletions?since=<last sync>`, then fetch `/jobs/:id/summary` for each job that changed. `updated_since` is inclusive, so de-duplicate by ID.

```sh
curl -H "Authorization: Bearer $TOKEN" \
  "https://your-host/api/v1/jobs?updated_since=2026-10-01T00:00:00Z"
```

## Development

```sh
npm run migrations:apply:local
npm run dev                   # builds both UIs, then wrangler dev (needs wrangler.toml and .dev.vars)
npm run dev:console           # Vite dev server for the console
npm run watch:scanner         # rebuild the scanner bundle on change
```

```sh
npm run typecheck
npm run lint
npm test                      # unit tests (domain logic)
npm run test:integration      # integration tests (real D1 + Workers runtime via Miniflare)
npm run check:scanner-es2017  # CI guard: scanner bundle must contain only ES2017 syntax
```

Not done yet: Playwright end-to-end tests and UI languages other than English.

## License

Apache-2.0, see [LICENSE](./LICENSE).
