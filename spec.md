# ScanTally — Design Specification

Oct 2, 2026 · @Kenn Huang

## Overview

ScanTally is an open-source, Cloudflare-hosted web app for barcode-based stocktaking: staff scan items with keyboard-wedge handheld scanners, admins manage scan jobs from a desktop console, and external systems read the results over a read-only API.

**Goals (v1)**

- A handheld scanner (primary target: Panasonic FZ-N1, Android) joins a scan job by opening a URL from a QR code, with no login, and is immediately ready to scan.
- Every scan is recorded as an immutable event; totals are derived from events.
- Multiple scanners can work on one job at once; each scan records device ID and scanner name.
- Admins can map product barcodes that are not SKUs to SKU strings.
- External systems (later: the team's item management system) can read job results incrementally.
- Anyone can deploy it to their own Cloudflare account from the public repo; the repo contains no organization-specific data.

**Non-goals (v1)**

- Comparing counts against expected stock (variance reporting).
- Location (storage bin) tracking. The data model reserves it; see Future extensions.
- Product master data. ScanTally holds only a reference list of SKUs for recognition and display.
- Write access for external systems, webhooks.
- UI languages other than English (the app is i18n-ready).

**Glossary**

| Term | Meaning |
| --- | --- |
| Scan job | One stocktaking session (e.g. "Warehouse A, Oct 2026"). Has a status and a scanner join token. |
| Scan event | One scan or correction: barcode, quantity, device, scanner name, timestamps. Append-only. |
| Device | A browser instance on a scanner, identified by a random ID stored in that browser. |
| Barcode mapping | Rule that maps a product barcode to a SKU string. Many barcodes may map to one SKU. |
| SKU reference list | Imported list of known SKUs with display names; not a master record. |
| Resolution | Turning a scanned barcode into a SKU (or "unknown") using mappings and the SKU list. |
| Freeze | Storing the resolved per-SKU result when a job is closed, so later mapping changes do not alter it. |
| Member / Admin | The two OIDC roles for console users. |

## Architecture and tech stack

ScanTally is a single Cloudflare Worker that serves the scanner page, the admin console and all APIs, backed by one D1 database and an external OIDC provider.

&#91;embedded content: ScanTally architecture · 3 clients, 1 Worker, D1, OIDC provider\]

Each client reaches its own route group in the same Worker. The Worker verifies console sessions and external tokens against the OIDC provider; console browsers are also redirected to the provider's login page.

| Layer | Choice |
| --- | --- |
| Runtime | Cloudflare Workers; static assets for scanner and console served by the same Worker |
| Language | TypeScript (strict) everywhere |
| HTTP framework | Hono |
| Database | Cloudflare D1, raw SQL or a thin query builder (e.g. Kysely with a D1 dialect); migrations via `wrangler d1 migrations` |
| Validation and API schema | Zod, with OpenAPI generated from the same schemas |
| JWT and OIDC | `jose` (Web Crypto only) |
| Scanner page | Vanilla TypeScript or Preact, bundled to ES2017 |
| Admin console | Preact or React SPA, Vite build; QR rendered client-side (e.g. `qrcode` package) |
| i18n | Message catalogs per locale (`en` only in v1), e.g. a small ICU-format library |
| Tests | Vitest, Miniflare (local D1), Playwright |

The `domain/` code is pure and has no Cloudflare imports, so business rules are testable in isolation.

## Data model

All data lives in one Cloudflare D1 (SQLite) database, managed with versioned SQL migrations. IDs are ULIDs (sortable) unless noted; timestamps are UTC ISO-8601 strings with milliseconds.

**`jobs`**

| Column | Type | Notes |
| --- | --- | --- |
| id | text PK | ULID |
| name | text | required, 1–120 chars |
| description | text | optional |
| status | text | `open` \| `paused` \| `closed` |
| normalize\_upc\_ean | integer (bool) | per-job UPC-A → EAN-13 switch, default 0 |
| token\_hash | text, unique | SHA-256 of the scanner join token; used for lookup |
| token\_enc | text | token encrypted with AES-GCM (key in a Worker secret), so the console can re-display the QR |
| token\_version | integer | incremented on regenerate |
| archived | integer (bool) | default 0 |
| created\_by\_sub, created\_by\_name | text | OIDC subject and display name |
| created\_at, updated\_at, closed\_at | text | `updated_at` changes on any change to the job or its events |
| closed\_by\_sub | text |  |

**`job_devices`** — PK (job\_id, device\_id): scanner\_name, user\_agent, first\_seen\_at, last\_seen\_at, revoked\_at (null = active). A revoked device is rejected until the token is regenerated and it rejoins.

**`scan_events`** (append-only; rows are never updated except the late-acceptance fields)

| Column | Type | Notes |
| --- | --- | --- |
| id | text PK | UUID generated on the device; the dedup key |
| job\_id | text FK | indexed with server\_received\_at |
| kind | text | `scan` \| `void` \| `correction` |
| barcode\_raw | text | exactly as received |
| barcode\_norm | text | after basic normalization (always) |
| barcode\_ean | text | UPC-A → EAN-13 form, or same as norm when not applicable |
| quantity | integer | ≥ 1 for `scan`; signed (non-zero) for `correction`; null for `void` |
| voids\_event\_id | text | target event for `void` |
| location | text | reserved, always null in v1 |
| device\_id, scanner\_name | text | null for console-made corrections |
| actor\_sub, actor\_name, reason | text | console actor and required reason for `correction` and console voids |
| client\_scanned\_at | text | device clock |
| server\_received\_at | text | server clock |
| late | integer (bool) | received while job was not `open` |
| late\_decision | text | null \| `accepted` \| `rejected`; set from the console |

Indexes: (job\_id, server\_received\_at), (job\_id, barcode\_norm), (job\_id, barcode\_ean).

**`job_result_lines`** (frozen result, written on close and on admin re-freeze) — PK (job\_id, line\_key): line\_type (`sku` | `unknown`), sku, display\_name, quantity, barcodes (JSON array of contributing normalized barcodes), unknown\_reason (`unmapped` | `ambiguous`), frozen\_at.

**`barcode_mappings`** — id, barcode\_norm (unique), barcode\_ean (indexed, not unique), sku, note, created\_by\_sub, created\_at, updated\_at. Rejected if barcode\_norm starts with the location prefix.

**`sku_refs`** — sku (PK, case-sensitive), name, imported\_at. Replaced wholesale on each CSV import (in one D1 batch).

**`settings`** — key/value. v1 keys: `location_prefix` (default `LOC-`).

**`change_log`** — seq (autoincrement), entity\_type (`job` | `mapping` | `sku_ref`), entity\_id, change (`created` | `updated` | `status_changed` | `events_appended` | `corrected` | `refrozen` | `archived` | `unarchived` | `deleted`), actor, at. Drives `updated_since` and the future webhook dispatcher. Written in the same D1 batch as the change it records.

**`job_tombstones`** — job\_id (PK), name, deleted\_at, deleted\_by\_sub. Remains after a job and its rows are hard-deleted.

Totals are always computed from `scan_events`: an event counts if it is not voided and either `late = 0` or `late_decision = 'accepted'`.

## Scan job lifecycle

A job is created `open`, can move between `open` and `paused`, and closes exactly once; `closed` is final.

&#91;embedded content: Scan job lifecycle · 3 states, archive flag, delete\]

Archiving is a flag, not a state: it hides a job from default lists and from the external API unless `include_archived=true`.

| Action | From | Who | Effect |
| --- | --- | --- | --- |
| Create | — | member | New job `open`, token generated |
| Pause / Resume | open ↔ paused | member | Scanners show paused banner; new scans blocked |
| Close | open, paused | member | Freeze result into `job_result_lines` in the same D1 batch; set `closed_at` |
| Accept / reject late events | open, paused | member | Late events count only if accepted |
| Accept / reject late events | closed | admin | Same, then automatic re-freeze |
| Correction, void | closed | admin | New `correction` or `void` event with required reason, then automatic re-freeze |
| Re-freeze | closed | admin | Recompute frozen result from current mappings |
| Regenerate token | open, paused | member | Old URL invalid; all devices must rejoin |
| Archive / Unarchive | any | admin | Toggle flag |
| Delete | any | admin | Remove job and all its rows; write tombstone |

Every action updates `jobs.updated_at` and writes a `change_log` row in the same D1 batch. Invalid transitions return 409 with code `invalid_transition`.

## Scanner client

The scanner client is a single page at `/s/<token>`, built for the Panasonic FZ-N1's older Android Chrome. No login; the token in the URL is the credential.

**Compatibility constraints**

- Target ES2017 output with no reliance on newer browser APIs (no top-level await, optional chaining must be transpiled, no CSS container queries). Test against Chrome 60-era behavior.
- No Service Worker or PWA in v1.
- Small bundle (target under 100 kB gzipped), no heavy framework required. Vanilla TypeScript or Preact are both acceptable.
- Layout sized for a 5-inch portrait screen, large tap targets (min 48 px).

**Join flow**

1. Device opens `/s/<token>`. Page reads `deviceId` from localStorage, or creates a UUID v4 and stores it.
2. If no scanner name is stored, show a name prompt (free text, 1–40 chars). Name is stored per device and pre-filled for later jobs; it can be changed from the page menu at any time.
3. Client calls `POST /api/scan/session` with token, deviceId, name. Server validates the token, registers or updates the device in `job_devices`, and returns job name, status, and recent context.
4. Page enters the ready state with the input focused. Invalid or regenerated token, revoked device, or deleted job shows a full-screen message asking the user to scan a new QR code.

**Input handling**

- One always-focused text input with `inputmode="none"` and `autocomplete="off"` so the soft keyboard does not open. Refocus on blur, on visibility change, and after any dialog closes.
- A barcode ends at Enter (the FZ-N1 is configured with an Enter suffix; see documentation deliverables). Empty submissions are ignored.
- Quantity mode: a "Qty" button opens a numeric pad (this one does show the keyboard). The entered quantity (1–9999) applies to the next scan only, then reverts to 1. The pending quantity is shown prominently until used or cancelled.
- "Undo last" voids the device's most recent non-voided scan in this job, after a one-tap confirm. It creates a `void` event; it never deletes.

**Feedback per scan**

| Result | Color | Sound | Vibration |
| --- | --- | --- | --- |
| Known SKU | green | short high beep | 1 short |
| Unknown barcode | amber, with "Unknown barcode" label | double beep | 2 short |
| Rejected (job paused/closed, device revoked) | red | low tone | 1 long |

Sounds use Web Audio (generated tones, no audio files). Resolution for feedback comes from the server response; while offline, the client shows a neutral "Queued" state instead.

**Screen content**

- Job name and status banner (open / paused / closed). When the client knows the job is paused or closed, new scans are blocked with red feedback. Events captured before the client learned of the change are still sent, and the server flags them as late.
- Last scanned item: SKU, display name, quantity added, and that SKU's current total across all devices in the job.
- The device's last 10 events, with voided ones struck through.
- Sync indicator: "All synced" or "N pending", plus an offline badge.

**Offline queue**

- Every scan is first written to a local queue (IndexedDB, falling back to localStorage) keyed by its event UUID, with `client_scanned_at`.
- A background loop posts queued events in batches (up to 50) to `POST /api/scan/events`, with exponential backoff (1 s to 30 s) while offline or on 5xx.
- The server returns per-event results; an event is removed from the queue only after the server acknowledges it (inserted or already existed). The server ignores duplicate IDs, so retries are safe.
- The queue survives tab closes and reboots; on load the page resumes sending.
- Context (current totals, recent list) refreshes from `GET /api/scan/state` every 5 s while visible.

## Admin console

The console is a desktop-first SPA under `/app`, behind OIDC login. Any modern browser; no legacy constraints. Live views poll for changes every 4 s while the tab is visible, using a cursor so only new events are fetched.

| Screen | Who | Contents and actions |
| --- | --- | --- |
| Jobs list | member | Filter by status, archived toggle, search by name. Columns: name, status, created by, created, updated, total units, unknown count. |
| Create job | member | Name, description, UPC→EAN normalization switch. On create, go to the job page with the QR shown. |
| Job: Scanner QR | member | Large QR of the full join URL, plus the URL as text with a copy button. "Regenerate link" (confirm) invalidates the old token and disconnects all devices. |
| Job: Live summary | member | One row per SKU: SKU, name, quantity, contributing barcodes. Unknown barcodes in a separate panel with "Map this barcode" inline action. Late events panel with Accept / Reject per event or in bulk. |
| Job: Events | member | Paginated raw event log with filters (device, scanner name, barcode, kind, late). Voided events shown struck through with a link to the void. |
| Job: Devices | member | Device ID (short), scanner name, first/last seen, event count, active/revoked. "Disconnect" revokes a device. |
| Job: Status controls | member | Pause, Resume, Close (confirm, shows final summary first). Change normalization switch while not closed. |
| Job: Corrections | admin | On closed jobs only: add a correction (barcode, signed quantity, required reason) or void an event (required reason); "Re-freeze" recomputes the frozen result using current mappings. Every action is logged with actor and reason. |
| Job: Archive / Delete | admin | Archive/unarchive. Delete requires typing the job name; creates a tombstone. |
| Job: Export | member | CSV download: summary (frozen result if closed, live otherwise) and raw events. UTF-8 with BOM. |
| Barcode mappings | admin edits, member views | Table with search; add, edit, delete; conflict badges (two mappings with the same EAN form but different SKUs). CSV import (upsert, with a preview of adds, changes and rejected rows before commit) and CSV export. |
| SKU reference list | admin edits, member views | Table with search. CSV import replaces the whole list after a preview; CSV export. |
| Settings | admin | Location barcode prefix. On change, lists existing mappings that start with the new prefix for the admin to resolve; nothing is deleted automatically. |

**CSV formats** (header row required, comma-separated, UTF-8 with or without BOM)

```csv
barcode,sku,note
4710088410610,SKU-00123,Blue pen 12-pack
```

```csv
sku,name
SKU-00123,Blue pen
```

Summary export columns: `line_type,sku,name,quantity,barcodes`. Events export columns: all `scan_events` columns except internal hashes.

## Barcode normalization and resolution

Events store the raw barcode; SKUs are resolved at read time with the current mappings, and frozen when a job closes. Normalization lives in one pure, unit-tested module shared by the scanner endpoint, CSV import and the mapping editor.

**Basic normalization (always on)** → `barcode_norm`

1. Remove ASCII control characters (U+0000–U+001F, U+007F) and zero-width characters (U+200B–U+200D, U+FEFF).
2. Trim leading and trailing whitespace (including U+00A0).
3. No case change, no other edits. Reject if empty or longer than 128 characters.

**UPC-A → EAN-13 form** → `barcode_ean`

- If `barcode_norm` is exactly 12 digits, `barcode_ean` = `"0" + barcode_norm`. Otherwise `barcode_ean` = `barcode_norm`.
- No check-digit validation in v1 (record what was scanned; do not reject).
- Computed for every event and every mapping regardless of job settings. The job's `normalize_upc_ean` switch only decides which column is used for matching and grouping.

**Resolution order** for a job, using key = `barcode_ean` if the job's switch is on, else `barcode_norm`:

1. Mapping lookup on the matching mapping column. Exactly one distinct SKU → that SKU. More than one distinct SKU (possible only in EAN mode) → unknown, reason `ambiguous`.
2. Else, if the key equals a SKU in `sku_refs` (exact, case-sensitive) → that SKU.
3. Else → unknown, reason `unmapped`.

Display name comes from `sku_refs` when present, else the mapping note, else empty.

**Grouping:** summary lines group by resolved SKU. Unknown barcodes group by the key. A SKU line lists all contributing keys.

**Freezing:** on close, the resolved summary is written to `job_result_lines` in the same D1 batch as the status change. Closed jobs always read from `job_result_lines`. Admin "Re-freeze" rewrites it from current mappings and logs a `refrozen` change.

**Location prefix:** barcodes starting with the configured prefix are recorded as ordinary scans in v1 (they will resolve as unknown). Mappings whose `barcode_norm` starts with the prefix are rejected in the editor and in CSV import.

## Authentication, authorization and security

Three kinds of callers, each with its own credential: scanners (job token), console users (OIDC session), external systems (OIDC client-credentials token).

**Console users (generic OIDC; Keycloak is the reference IdP)**

- Authorization Code flow with PKCE, handled by the Worker (confidential client). After callback, the Worker issues its own session cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, signed and encrypted, 8 h lifetime, refreshed while active. No IdP tokens are sent to the browser.
- Roles are read from a configurable claim path (default for Keycloak: `resource_access.<client_id>.roles`). Role names are configurable; defaults `inventory-member` and `inventory-admin`. Admin implies member. A user with neither is shown "No access".
- Logout clears the session and redirects to the IdP end-session endpoint when the provider advertises one.
- CSRF: all state-changing console calls require a per-session CSRF token header in addition to SameSite.

**External systems**

- `Authorization: Bearer <access token>` obtained by the client-credentials flow from the same IdP.
- The Worker verifies signature (JWKS fetched from the issuer's discovery document, cached 1 h, refetched on unknown `kid`), `iss`, `aud` (configurable), `exp`/`nbf` with 60 s leeway, and the configurable API role (default `inventory-api-read`).
- Verification is behind a `ApiAuthenticator` interface so a hashed API-key authenticator can be added later without touching API handlers.

**Scanner token**

- 32 random bytes from `crypto.getRandomValues`, base64url (43 chars). Stored as SHA-256 hash for lookup plus AES-GCM ciphertext for re-display.
- Valid while the job is not deleted and the token version is current. Requests to a closed job are accepted only to flag late events; a paused job likewise.
- Each device request carries `deviceId`; revoked devices get 403 with code `device_revoked`.
- The token never appears in server logs: log the job ID instead and strip the path segment in any request logging. Scanner pages send `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`.

**Abuse protection**

- In the Worker: Cloudflare Workers Rate Limiting binding on `/api/scan/*` keyed by client IP (default 120 requests/min) and on invalid-token responses (default 10/min per IP, then 429).
- Payload limits: 50 events per batch, 128 chars per barcode, 64 kB per request body.
- Deployment guide documents optional Cloudflare WAF rate-limit rules and bot settings for the zone.

**General**

- HTTPS only (Cloudflare default); HSTS header.
- Strict Content-Security-Policy on all pages (self only, no inline scripts).
- Input validation with a schema library (e.g. Zod) on every endpoint; consistent error format `{ "error": { "code", "message" } }`.
- Secrets (OIDC client secret, session key, token encryption key) only as Worker secrets, never in `wrangler.toml`.

## API endpoints

All APIs are JSON over HTTPS. The external API is versioned under `/api/v1` and documented by an OpenAPI 3.1 file in the repo, generated from the same schemas used for validation. Scanner and console APIs are internal and may change between releases.

**Scanner API** (credential: token in body or path, plus `deviceId`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/scan/session` | Join or rejoin: `{ token, deviceId, scannerName, userAgent }` → job name, status, server time |
| POST | `/api/scan/events` | Append up to 50 events `{ id, kind: scan\|void, barcode, quantity, voidsEventId, clientScannedAt }` → per-event `{ id, result: inserted\|duplicate\|rejected, late, resolution: { sku, name, unknownReason }, skuTotal }` |
| GET | `/api/scan/state?token=&deviceId=` | Job status, this device's last 10 events, totals for SKUs in that list |

Scanner `void` events may only target the same device's events in the same job.

**Console API** (credential: session cookie + CSRF header; role in brackets)

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/api/console/jobs` | List (filters), create \[member\] |
| GET, PATCH | `/api/console/jobs/:id` | Detail; edit name, description, normalization switch \[member\] |
| POST | `/api/console/jobs/:id/pause` \| `resume` \| `close` | Status changes \[member\] |
| POST | `/api/console/jobs/:id/regenerate-token` | New token, all devices must rejoin \[member\] |
| GET | `/api/console/jobs/:id/qr` | Join URL for QR rendering (QR drawn client-side) \[member\] |
| GET | `/api/console/jobs/:id/summary` | Live or frozen summary + unknowns + late events \[member\] |
| GET | `/api/console/jobs/:id/changes?cursor=` | Incremental feed for polling \[member\] |
| GET | `/api/console/jobs/:id/events` | Paginated, filterable events \[member\] |
| GET, POST | `/api/console/jobs/:id/devices`, `…/devices/:deviceId/revoke` | Devices \[member\] |
| POST | `/api/console/jobs/:id/late-decisions` | Accept/reject late events in bulk \[member while not closed, admin when closed\] |
| POST | `/api/console/jobs/:id/corrections` | Correction or void with reason \[admin, closed jobs only\] |
| POST | `/api/console/jobs/:id/refreeze` | \[admin\] |
| POST | `/api/console/jobs/:id/archive` \| `unarchive` | \[admin\] |
| DELETE | `/api/console/jobs/:id` | Body `{ confirmName }` \[admin\] |
| GET | `/api/console/jobs/:id/export/summary.csv`, `…/events.csv` | CSV \[member\] |
| CRUD | `/api/console/mappings`, `POST …/import?dryRun=`, `GET …/export.csv` | \[admin writes, member reads\] |
| GET, POST | `/api/console/skus`, `POST …/import?dryRun=`, `GET …/export.csv` | \[admin writes, member reads\] |
| GET, PUT | `/api/console/settings` | \[admin\] |
| GET | `/api/console/me` | Current user, roles, CSRF token |

**External API v1** (credential: bearer token with API role; read-only)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/jobs?status=&updated_since=&include_archived=&cursor=&limit=` | Jobs ordered by `updated_at`, max 200 per page |
| GET | `/api/v1/jobs/:id` | Job metadata including status, `updated_at`, `closed_at`, normalization switch |
| GET | `/api/v1/jobs/:id/summary` | Per-SKU lines and unknown lines; field `frozen: true` for closed jobs |
| GET | `/api/v1/jobs/:id/events?cursor=&limit=` | Raw events in `server_received_at` order, max 1000 per page |
| GET | `/api/v1/deletions?since=` | Tombstones for hard-deleted jobs |
| GET | `/api/v1/mappings?updated_since=&cursor=` | Barcode mappings |
| GET | `/api/v1/skus` | SKU reference list |
| GET | `/api/v1/changes?after_seq=&limit=` | Raw `change_log` feed, the basis for future webhooks |

Pagination uses opaque cursors. `updated_since` is inclusive; clients should de-duplicate by ID. Recommended sync loop (documented): poll `/jobs?updated_since=<last seen>` and `/deletions?since=<last seen>`, then fetch `/summary` for changed jobs.

## Deployment, packaging and documentation

ScanTally ships as a public GitHub repository, licensed Apache-2.0, that anyone can deploy to their own Cloudflare account with `wrangler`. The repo must contain no organization-specific values: no account IDs, database IDs, domains, IdP URLs, client IDs or names.

**Repository layout**

```
scantally/
  src/
    worker/          # Hono app: routes, middleware, auth, rate limiting
    domain/          # pure logic: normalization, resolution, aggregation, state rules
    db/              # D1 queries and batch builders
    scanner/         # scanner page (ES2017 target)
    console/         # admin SPA
    shared/          # Zod schemas, types, i18n message catalogs (en)
  migrations/        # D1 SQL migrations, numbered
  openapi/           # generated openapi.yaml for /api/v1
  test/              # unit, integration (Miniflare/D1), e2e (Playwright)
  docs/              # see list below
  wrangler.example.toml
  .github/workflows/ # CI; optional deploy workflow
  LICENSE, NOTICE, README.md, CONTRIBUTING.md, SECURITY.md, CHANGELOG.md
```

**Configuration**

| Name | Kind | Purpose |
| --- | --- | --- |
| `DB` | D1 binding | Main database |
| `RATE_LIMIT_SCAN`, `RATE_LIMIT_BAD_TOKEN` | Rate limiting bindings | Abuse protection |
| `PUBLIC_BASE_URL` | var | Used to build join URLs and OIDC redirect URI |
| `OIDC_ISSUER` | var | Discovery base URL |
| `OIDC_CLIENT_ID` | var | Console client |
| `OIDC_CLIENT_SECRET` | secret | Console client |
| `OIDC_ROLES_CLAIM` | var | Claim path for roles, `{client_id}` placeholder allowed |
| `ROLE_MEMBER`, `ROLE_ADMIN`, `ROLE_API_READ` | var | Role names, defaults as above |
| `API_AUDIENCE` | var | Expected `aud` for external tokens |
| `SESSION_SECRET` | secret | Session cookie signing/encryption |
| `TOKEN_ENC_KEY` | secret | AES-GCM key for scanner tokens |

The Worker refuses to start requests (500 with a clear message) if a required value is missing.

**CI (GitHub Actions)**: on every push and PR run typecheck, lint, unit and integration tests, build, and an ES2017 syntax check of the scanner bundle. An optional `deploy.yml` deploys from `main` using repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` and applies D1 migrations first; it is disabled unless those secrets exist.

**Documentation deliverables** (English, in `docs/`)

1. `README.md`: what it is, screenshots, feature list, quick start, links.
2. `docs/deploy-cloudflare.md`: prerequisites, create D1, copy and fill `wrangler.example.toml`, set secrets, run migrations, deploy, custom domain, recommended WAF and rate-limit rules, upgrading (migrations), backups and restore with D1 Time Travel and `wrangler d1 export`.
3. `docs/oidc-keycloak.md`: create the confidential client, redirect URIs, client roles, role mapper so roles appear in the token, assigning roles to users, service-account client for external systems with `inventory-api-read`, audience mapper. Short notes for other OIDC providers.
4. `docs/api.md` + `openapi/openapi.yaml`: authentication, sync loop, pagination, error codes, examples with `curl`.
5. `docs/scanner-setup.md`: generic keyboard-wedge requirements (Enter suffix, no prefix, keyboard output), plus an FZ-N1 section: enable keyboard output in the barcode reader settings, set Enter as suffix, disable sounds if the page's sounds are preferred, add a home-screen shortcut, keep Chrome updated.
6. `docs/user-guide.md`: running a stocktake end to end, handling unknown and late events, closing and corrections.
7. `docs/architecture.md`: a copy of this specification's architecture and data model sections.
8. `docs/i18n.md`: how to add a language (catalog format, adding the locale switch).
9. `SECURITY.md`: reporting vulnerabilities, threat model summary (token-in-URL, rate limits).

## Acceptance criteria and testing

v1 is done when every item below passes in CI or in a documented manual check on a real FZ-N1.

**Functional**

- [ ] A member logs in via Keycloak, creates a job, and sees a QR code; opening its URL on an FZ-N1 reaches the ready state after entering a name, with no login.
- [ ] Scanning 30 items in a row with an Enter-suffixed wedge records 30 events with no dropped or merged scans, at a pace of 3 scans per second.
- [ ] Quantity mode records the entered quantity for one scan, then reverts to 1.
- [ ] Undo last creates a void; the summary drops by the voided quantity on both scanner and console within 5 s.
- [ ] Two devices scanning the same job concurrently produce correct combined totals, and each event shows its device and scanner name.
- [ ] With Wi-Fi off, 100 scans queue locally; after reconnect all arrive exactly once, including after a page reload while offline.
- [ ] Events arriving after pause or close are flagged late and excluded from totals until accepted.
- [ ] An unknown barcode gives amber feedback; mapping it in the console reassigns its past events to the SKU in an open job.
- [ ] Closing a job freezes the summary; changing mappings afterwards does not change it until an admin re-freezes.
- [ ] With the UPC→EAN switch on, `012345678905` and `0012345678905` group together; with it off they stay separate. Conflicting mappings resolve as `ambiguous`.
- [ ] Regenerating the link rejects the old URL and disconnects devices; revoking a device rejects only that device.
- [ ] Mapping and SKU CSV import show a dry-run preview and reject rows using the location prefix.
- [ ] Deleting a job requires the name, removes its data, and the deletion appears in `/api/v1/deletions`.
- [ ] An external client with a client-credentials token and the API role can run the documented sync loop; a token without the role gets 403.
- [ ] Summary and event CSVs open correctly in Excel, including non-ASCII names.

**Non-functional**

- [ ] Scanner bundle passes the ES2017 syntax check and is under 100 kB gzipped.
- [ ] Scanner token never appears in Worker logs (verified by an integration test capturing logs).
- [ ] Rate limits return 429 at the configured thresholds.
- [ ] A fresh deployment following only `docs/deploy-cloudflare.md` and `docs/oidc-keycloak.md` works end to end.
- [ ] A repository grep finds no organization-specific domain, ID or name.

**Test layers**

- Unit (Vitest): normalization, resolution, aggregation, state transitions, CSV parsing. Normalization and resolution need table-driven tests covering every rule in the normalization section.
- Integration (Vitest + Miniflare with local D1): every API endpoint, idempotent event insert, batch atomicity on close, role checks, JWT verification with a test JWKS.
- End to end (Playwright): console flows with a mock OIDC provider; scanner flows with simulated keyboard-wedge input and offline toggling.

## Future extensions

These are out of scope for v1, but v1 must not block them.

| Extension | What v1 already reserves |
| --- | --- |
| Location tracking: scanning a barcode with the location prefix switches the device's current location | `scan_events.location`, `settings.location_prefix`, prefix rejection in mappings |
| Webhooks to the item management system | `change_log` written atomically with every change; `/api/v1/changes` feed |
| API keys for simple clients | `ApiAuthenticator` interface |
| SKU sync from the item management system | `sku_refs` is a replaceable reference list, not a master record |
| Write API for external systems | Versioned `/api/v1` namespace; console write logic in `domain/` reusable by new routes |
| Variance against expected stock | Summary lines keyed by SKU, ready to join with expected quantities |
| Traditional Chinese UI | All UI strings in message catalogs from day one |

