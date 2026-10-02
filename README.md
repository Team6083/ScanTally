# ScanTally

ScanTally is an open-source, Cloudflare-hosted web app for barcode-based stocktaking. Staff scan items with keyboard-wedge handheld scanners, admins manage scan jobs from a desktop console, and external systems read the results over a read-only API.

This repository currently implements the **backend**: the Cloudflare Worker (Hono), the D1 schema and domain logic, and all three API groups (scanner, console, external). The scanner page and admin console UI are not yet implemented; every endpoint can be exercised directly over HTTP.

See [`spec.md`](./spec.md) for the full product specification.

## Stack

- Cloudflare Workers (Hono) + D1, queried with [Kysely](https://kysely.dev/) (`kysely-d1`)
- Zod for validation; the external API (`/api/v1`) is defined with `@hono/zod-openapi` and documented by [`openapi/openapi.yaml`](./openapi/openapi.yaml)
- `jose` for OIDC (Authorization Code + PKCE for the console, bearer/JWKS for external systems)
- Vitest, with `@cloudflare/vitest-pool-workers` for integration tests against a real local D1/Workers runtime

## Quick start

```sh
npm install
cp wrangler.example.toml wrangler.toml   # fill in your own D1 database_id
npm run migrations:apply:local
cp .dev.vars.example .dev.vars           # if present, else see below
npm run dev
```

You'll need to set these as Worker secrets (locally, via a `.dev.vars` file; in production, via `wrangler secret put`):

| Secret | Purpose |
| --- | --- |
| `OIDC_CLIENT_SECRET` | Console OIDC confidential client secret |
| `SESSION_SECRET` | Base64, 32 bytes — console session cookie encryption key |
| `TOKEN_ENC_KEY` | Base64, 32 bytes — AES-GCM key used to re-display scanner join tokens |

Generate a 32-byte base64 key with `openssl rand -base64 32`.

## Testing

```sh
npm run typecheck
npm run lint
npm test               # unit tests (domain logic)
npm run test:integration  # integration tests (real D1 + Workers runtime via Miniflare)
```

## License

Apache-2.0, see [LICENSE](./LICENSE).
