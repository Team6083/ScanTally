# ScanTally

ScanTally is an open-source, Cloudflare-hosted web app for barcode-based stocktaking. Staff scan items with keyboard-wedge handheld scanners, admins manage scan jobs from a desktop console, and external systems read the results over a read-only API.

- **Scanner client** (`/s/<token>`): open a job's QR code on a handheld scanner and start scanning. No login; the URL token is the credential. Works offline and syncs later.
- **Admin console** (`/app`): create and manage jobs, map barcodes to SKUs (globally, or per job), review unknown barcodes and late events, correct results, export CSV. Sign-in via OIDC.
- **External API** (`/api/v1`): read-only, bearer-token API for syncing job results into another system. Documented in [`api/openapi.yaml`](./api/openapi.yaml).

## How it works

- Every scan is stored as an immutable event (barcode, quantity, device, scanner name, timestamp). Totals are computed from events; mistakes are fixed by adding `void` or `correction` events, never by editing.
- Several devices can work on the same job at once. Each device is identified by a random ID kept in the browser, and admins can revoke a device.
- **Jobs have an owner and can be shared**, like files in a cloud drive. Access is the higher of the job's **general access** (`off`, all members can view, all members can edit) and a per-user share (**viewer** or **editor**). New jobs are private (`off`); jobs that existed before sharing was introduced became "all members can edit" so nobody lost access. People are picked by name from a directory filled at login, so someone who has never signed in cannot be added yet. Sharing never grants more than the member role: without the role, all access is gone. Opening a job without access returns 404. The scanner join link is unaffected. The external API follows the same rules for a person's own access token (jobs, one job and its summary only); tokens with an API read role keep reading everything.

  | | Viewer | Editor | Owner | Admin |
  |---|---|---|---|---|
  | Summary, events, CSV exports | yes | yes | yes | yes (all jobs) |
  | Scanner QR / join link, device management | no | yes | yes | yes |
  | Rename, pause/resume/close, regenerate link, job mappings (open or paused job) | no | yes | yes | yes |
  | Manage shares and general access, transfer ownership (the old owner becomes an editor) | no | no | yes | yes |
  | Archive, unarchive, delete (delete re-checks the session with the IdP) | no | no | yes | yes |
  | Corrections, re-freeze, late-scan decisions and mappings on closed jobs, promote mappings | no | no | no | yes |

  Admins act as owner on every job. The job list shows every job you can access with its owner and an All / Mine / Shared with me filter.
- Barcodes are normalized on the way in (control and zero-width characters stripped, whitespace trimmed, optional UPC-A → EAN-13 form per job). SKUs are resolved at read time in layers: the job's own mappings, then the global mappings, then the imported SKU reference list. The first layer with an answer wins, so a job can override a global mapping for itself only. Every barcode in a summary shows which layer resolved it. Unknown or ambiguous barcodes are reported separately.
- A job's behaviour is a set of **feature switches**, chosen when it is created (the create dialog offers presets and an "Adjust switches" section) and fixed afterwards; only UPC/EAN normalization stays editable until the job is closed. Existing jobs are "Receiving count".
  - **SKU resolution**: on resolves barcodes to SKUs as above; off makes the barcode the item (one result line per barcode with a count, no mappings, no unknown lines).
  - **Location switching**: a barcode starting with the global `location_prefix` setting (Settings page, default `LOC-`) is a location code. Scanning one sets that device's current location (kept on the device); scanning an item before any location is blocked on the scanner. Each event records its location and results are counted per location x SKU (or barcode). Location codes themselves are not recorded and are not validated against a list.
  - **Duplicate warning**: a barcode already scanned anywhere in the job (any device or location) makes the scanner warn with a distinct sound and message. The scan is still recorded; Undo removes it. Offline, the device checks the scans it knows; the server's answer covers all devices.
  - **Quantity input**: off hides Qty and Edit qty on the scanner and every scan counts as 1.

  | Preset | SKU resolution | Location | Duplicate warning | Quantity input |
  | --- | --- | --- | --- | --- |
  | Receiving count (default) | on | off | off | on |
  | Warehouse / shelf count | on | on | off | on |
  | Generic capture (receipts, serials) | off | off | on | off |

- **Global mappings** are the default and are managed by admins. **Job mappings** apply only to one job: members manage them while the job is open, admins can correct them after it closes (with a reason), and admins can promote them to the global table.
- **Conversion rules** (admins edit, members view and test) rewrite a scanned barcode with a regular expression before it is resolved, and can multiply the quantity (e.g. a box barcode counting as 6). The first enabled matching rule wins; rules are reordered by dragging, tried against sample barcodes before saving, and previewed for their impact on open jobs. Mappings match the converted code.
- A job is `open`, `paused` or `closed`. Closing a job **freezes** the resolved per-SKU results, so later mapping changes don't alter a finished count; admins can re-freeze explicitly (re-freezing uses the job's mappings and the current global mappings). Jobs can also be archived or deleted (deletions leave a tombstone so external systems can notice).
- Events that arrive after a job was paused or closed are flagged as late and only count once a user accepts them.

## Stack

- Cloudflare Workers ([Hono](https://hono.dev/)) + D1, queried with [Kysely](https://kysely.dev/) (`kysely-d1`)
- Zod for validation; the external API is defined with `@hono/zod-openapi`, and `api/openapi.yaml` is generated from the same schemas (`npm run openapi:generate`)
- `jose` for OIDC (Authorization Code + PKCE for the console, bearer/JWKS for external systems)
- Console sessions are stored server-side in D1; the Worker refreshes them at the IdP to detect revocations (see [`docs/oidc-keycloak.md`](./docs/oidc-keycloak.md))
- Scanner client: vanilla TypeScript bundled to an ES2017 IIFE with esbuild, no framework, targeting the old Android Chrome found on handheld scanners
- Admin console: React + Vite + Chakra UI v3, TanStack Query
- Both UIs are served as Workers Static Assets from the same Worker
- Vitest, with `@cloudflare/vitest-plugin` for integration tests against a real local D1/Workers runtime

`i18next` (27.2.10) and `react-i18next` (18.0.3) are pinned to exact versions, without a caret, because both major versions are very new (i18next 27 shipped in November 2026 and had many patch releases in its first weeks). Unpin them (back to `^`) once 27.x and 18.x have gone a few weeks without a regression-fix patch, and bump them deliberately with a console smoke test rather than through a blanket `npm update`.

Business rules live in `src/domain/` as pure functions with no Cloudflare imports.

## Deploying

Prerequisites: Node.js 26, a Cloudflare account, and an OIDC provider (Keycloak is the reference; any standards-compliant provider that can put roles in the token should work).

```sh
npm install
cp wrangler.example.toml wrangler.toml     # wrangler.toml is git-ignored
npx wrangler d1 create scantally           # put the returned database_id in wrangler.toml
```

Edit `wrangler.toml`: set `PUBLIC_BASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_AUDIENCE`, `ADMIN_ROLES` (required) and, optionally, `ALLOWED_ROLES` and `API_READ_ROLES` (see [roles](./docs/oidc-keycloak.md#roles)). `API_READ_ROLES` marks service callers with full read access to the external API; `ALLOWED_ROLES` (restricting who may use the console) and `ADMIN_ROLES` also decide which people may call the external API with their own token, scoped by job sharing. With `ALLOWED_ROLES` unset, no member can call the external API as a user (admins and service callers still can). `ROLE_MEMBER`, `ROLE_ADMIN`, `ROLE_API_READ`, `API_AUDIENCE` and `OIDC_ROLES_CLAIM` are no longer read. Never commit real account IDs, database IDs, domains or IdP details.

Secrets (set with `wrangler secret put <NAME>`; locally, put them in a `.dev.vars` file):

| Secret | Purpose |
| --- | --- |
| `OIDC_CLIENT_SECRET` | Console OIDC confidential-client secret |
| `SESSION_SIGNING_KEY` | Base64, exactly 32 bytes. HMAC key that signs the console session ID cookie |
| `OAUTH_STATE_KEY` | Base64, 32 bytes. AES-GCM key that encrypts the short-lived `st_oauth` cookie (OAuth state and PKCE verifier) |
| `TOKEN_ENC_KEY` | Base64, 32 bytes. AES-GCM key for scanner join tokens and for the IdP tokens stored with console sessions |

Each key serves one purpose only, so generate a separate value for each with `openssl rand -base64 32`. The old `SESSION_SECRET` is no longer read; when upgrading, set both new secrets (existing sessions are invalidated and everyone must sign in again), then `wrangler secret delete SESSION_SECRET`. Set both secrets before deploying: the config check runs on every route, so a missing or malformed key makes the scanner API return 500 too. The three keys (`SESSION_SIGNING_KEY`, `OAUTH_STATE_KEY`, `TOKEN_ENC_KEY`) must all differ.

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

The runtime secrets (`OIDC_CLIENT_SECRET`, `SESSION_SIGNING_KEY`, `OAUTH_STATE_KEY`, `TOKEN_ENC_KEY`) are set once with `wrangler secret put` and persist on the Worker, so CI doesn't need them. The job uses a `cf-production` environment, so you can require reviewer approval for each deploy. Since migrations run before the new code goes live, keep them backward compatible with the previous Worker version.

The workflow passes `--var APP_VERSION:<package.json version> --var APP_COMMIT:<tested commit SHA>` to `wrangler deploy`; they become the `X-App-Version` and `X-App-Commit` response headers, so nothing needs adding to `WRANGLER_TOML`. A manual `npx wrangler deploy` without those flags serves `unknown` for both. Each request also logs one `http_request` JSON line (`method`, `route` pattern, `status`, `duration_ms`, `request_id`); there is no health endpoint, so nothing is excluded from it.

`wrangler.example.toml` also defines an hourly Cron Trigger (`[triggers]`) that removes console sessions that can no longer be refreshed. Keep it in your `wrangler.toml`.

The `[[ratelimits]]` bindings in `wrangler.example.toml` throttle `/api/scan/*` per client IP (120 requests/minute, and 10/minute for invalid tokens). Cloudflare WAF rate-limiting rules in front are a sensible extra layer. Back up D1 with Time Travel or `wrangler d1 export`.

### Part lookup (optional)

The console can look up an unknown barcode on a [part-finder](https://github.com/Team6083/part-finder) server and fill the mapping dialog with the SKU it finds (part-finder covers UPC/EAN barcodes for goBILDA and REV Robotics, plus store SKUs). Set `PART_FINDER_URL` in `wrangler.toml` to the server's base URL (https only; plain http is accepted for `localhost`/`127.0.0.1`, or for any host when a Workers VPC service is bound as `PART_FINDER`, e.g. `[[vpc_services]] binding = "PART_FINDER" service_id = "..."`, in which case the Worker calls part-finder through that binding), and, if the server sets `API_KEY`, store the same value with `wrangler secret put PART_FINDER_API_KEY`. Leave `PART_FINDER_URL` unset to hide the button. The part-finder server must be a version whose `/api/v1/lookup` returns `{"items": [...]}` (December 2026 or later); with an older one every lookup fails with 502. The Worker calls part-finder itself, so the key never reaches the browser. A malformed `PART_FINDER_URL` is a configuration error like any other and makes every route return 500.

### SKU import from partbook (optional)

Admins can fill the SKU reference list from a [partbook](https://github.com/Team6083/partbook) server: **SKU reference → Import from partbook** lists the supplier SKUs of every active part, shows what would be added or renamed, and applies it after confirmation. Unlike the CSV import it never removes a SKU. Supplier parts without a SKU are left out, and when one SKU belongs to parts with different names, the first is used and the others are shown as rejected.

Set `PARTBOOK_BASE_URL` (the server's root, without `/api/v1`; same URL rules as `PART_FINDER_URL`, with `PARTBOOK` as the optional VPC binding) and `OIDC_SERVICE_CLIENT_ID` in `wrangler.toml`, and store the client's secret with `wrangler secret put OIDC_SERVICE_CLIENT_SECRET`. The button appears once all three are set. `PARTBOOK_TIMEOUT` limits each HTTP call of the import (default `5s`). The service account is described in [`docs/oidc-keycloak.md`](./docs/oidc-keycloak.md#service-account-for-outbound-calls).

### OIDC setup

Full instructions, including how session revocation works, are in [`docs/oidc-keycloak.md`](./docs/oidc-keycloak.md). In short:

- **Console**: a confidential client (Authorization Code + PKCE) with redirect URI `<PUBLIC_BASE_URL>/auth/callback`, roles `inventory-member` / `inventory-admin` in the access token, and **refresh tokens allowed**. The access token lifetime sets how long a revocation or role change can take to reach ScanTally; 5 minutes is recommended.
- **External systems**: a service-account client with the `inventory-api-read` role and an audience mapper so tokens carry `aud = OIDC_AUDIENCE`.
- **Token checks**: the console login validates the ID token (signature, `iss`, `aud` contains `OIDC_CLIENT_ID`, `azp`, `exp`, `nonce`) and the access token (signature, `iss`, `exp`, `azp` = `OIDC_CLIENT_ID`, same `sub`). External API tokens must have a valid signature, exact `iss`, `aud` = `OIDC_AUDIENCE`, `exp`/`nbf`, a `sub`, and `typ` exactly `Bearer`. `iss` must match `OIDC_ISSUER` exactly (including any trailing slash). `OIDC_CLOCK_SKEW` (optional, `60s` by default, also `2m`) sets the clock skew tolerated for `exp`/`nbf`; an invalid value makes every route return `500 config_error`.
- **`CORS_ALLOWED_ORIGINS`** (optional): see [External API](#external-api). An invalid value makes every route return `500 config_error`.
- **`OIDC_JWT_ALGS`** (optional): comma-separated signature algorithms accepted for those tokens. Unset or empty means `RS256`. Setting it **replaces** the default list, so a realm with keys of several algorithms must list every one (e.g. `RS256,ES256`). Valid values are `RS256/384/512`, `PS256/384/512`, `ES256/384/512` and `EdDSA`; anything else (`none`, `HS*`, a typo, wrong case, or an empty entry such as `RS256,`) is refused instead of silently ignored.
  > **Warning:** an invalid value makes the Worker return `500 config_error` on **every** route that validates config (the whole app, not just login). Check the value before deploying.

### Scanner setup

The scanner must act as a keyboard wedge: keyboard output enabled, **Enter** as the suffix, no prefix. On a Panasonic FZ-N1, enable keyboard output and the Enter suffix in the barcode reader settings, turn off the scanner's own beep if you prefer the web page's sounds, and keep Chrome updated. Open a job's QR code in the console, scan or open the URL on the device, enter a scanner name, and scan. Add the page to the home screen for quick access.

## External API

Authenticate with `Authorization: Bearer <access token>` from your IdP. Who is calling is decided by the token's roles:

- **Service caller**: the token has an `API_READ_ROLES` role (a client-credentials service account). Full read access to every endpoint below. Give `API_READ_ROLES` only to service accounts: anyone holding it reads every job.
- **User caller**: a person's own access token (e.g. a browser app using Authorization Code + PKCE) without an API read role, from an admin (`ADMIN_ROLES`) or, when `ALLOWED_ROLES` is set, a holder of an `ALLOWED_ROLES` role. Unlike the console, an unset `ALLOWED_ROLES` does not make everyone a member here. A user caller can read only `GET /jobs`, `GET /jobs/:id` and `GET /jobs/:id/summary`, and only for jobs they can see (owner, general access, a share; admins see all). A job they cannot see is `404 not_found`, like a missing one. Every other endpoint answers `403 missing_role`.
- Any other token gets `403 missing_role`.

Errors use `{ "error": { "code", "message", "details" } }` (`details` only when there is extra data; field errors of a `400 invalid_request` are in `details.fields`); lists use opaque cursors. Query parameters and JSON fields are camelCase. Every response, errors included, carries `X-App-Version`, `X-App-Commit` and `X-Request-ID` (a caller-supplied `X-Request-ID` of up to 128 letters, digits, `.`, `_`, `-` is echoed back; otherwise one is generated).

CORS is off by default. Set `CORS_ALLOWED_ORIGINS` to a comma-separated list of exact origins (e.g. `https://app.example.com`; no path or trailing slash) to let browser pages on those origins call `/api/v1` with a bearer token, or to a lone `*` for any origin; subdomain wildcards such as `https://*.example.com` are not supported, and an empty entry (e.g. `https://a.example,`) is refused. Preflights are answered without a token, API error responses (401, 403, 400, 404 and handler errors) carry the CORS headers too, but a `500 config_error` from an invalid configuration does not (the configuration is checked before CORS runs). Credentials are never allowed. Only `/api/v1` is affected; the console, scanner and `/auth` routes never get CORS headers.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/jobs` | Jobs ordered by `updatedAt` (`status`, `updatedSince`, `includeArchived`, `cursor`, `limit`); a user caller gets only the jobs they can see |
| `GET /api/v1/jobs/:id` | Job info (viewer access or more for a user caller), including its switches (`skuResolution`, `locationSwitching`, `duplicateWarning`, `quantityInput`) |
| `GET /api/v1/jobs/:id/summary` | Per-SKU and unknown-barcode totals (`lineType` `sku`, `unknown`, or `barcode` when SKU resolution is off), each barcode with its resolution source (`job_mapping`, `global_mapping`, `sku_ref`); `location` is set per line when the job has location switching, else `null`; `frozen: true` for closed jobs |
| `GET /api/v1/jobs/:id/mappings` | Mappings that apply only to this job (service callers only) |
| `GET /api/v1/jobs/:id/events` | Raw events (with their `location`), ordered by server receive time (service callers only) |
| `GET /api/v1/deletions?since=` | Tombstones for deleted jobs (service callers only) |
| `GET /api/v1/mappings`, `GET /api/v1/skus` | Global barcode mappings and SKU reference list (service callers only) |
| `GET /api/v1/changes?afterSeq=` | Raw change log (service callers only) |

Suggested sync loop: poll `/jobs?updatedSince=<last sync>` and `/deletions?since=<last sync>`, then fetch `/jobs/:id/summary` for each job that changed. `updatedSince` is inclusive, so de-duplicate by ID.

```sh
curl -H "Authorization: Bearer $TOKEN" \
  "https://your-host/api/v1/jobs?updatedSince=2026-10-01T00:00:00Z"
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
