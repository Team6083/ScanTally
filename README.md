# ScanTally

ScanTally is an open-source, Cloudflare-hosted web app for barcode-based stocktaking. Staff scan items with keyboard-wedge handheld scanners, admins manage scan jobs from a desktop console, and external systems read the results over a read-only API.

This repository implements the full stack: the Cloudflare Worker (Hono), the D1 schema and domain logic, all three API groups (scanner, console, external), the scanner client at `/s/<token>`, and the admin console SPA at `/app`.

Still missing: the `docs/` deliverables beyond this README (deployment, OIDC setup, API/sync-loop guide, scanner hardware setup, user guide, architecture, i18n), Playwright end-to-end tests, and an optional `deploy.yml` workflow. See [`spec.md`](./spec.md) for the full product specification.

## Stack

- Cloudflare Workers (Hono) + D1, queried with [Kysely](https://kysely.dev/) (`kysely-d1`)
- Zod for validation; the external API (`/api/v1`) is defined with `@hono/zod-openapi` and documented by [`openapi/openapi.yaml`](./openapi/openapi.yaml)
- `jose` for OIDC (Authorization Code + PKCE for the console, bearer/JWKS for external systems)
- Scanner client (`/s/<token>`): vanilla TypeScript bundled to an ES2017 IIFE with esbuild — no framework, targets the old Android Chrome on keyboard-wedge handheld scanners
- Admin console (`/app`): React + Vite + Chakra UI v3, TanStack Query for data/mutations
- Both UIs are served via Cloudflare Workers Static Assets (see `[assets]` in `wrangler.example.toml`); run `npm run build:scanner` and `npm run build:console` to produce `public/` before `wrangler dev` or `wrangler deploy` (`npm run dev` does this for you)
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
npm test                      # unit tests (domain logic)
npm run test:integration      # integration tests (real D1 + Workers runtime via Miniflare)
npm run build:scanner         # bundles src/scanner -> public/ (also: watch:scanner, check:scanner-es2017)
npm run build:console         # bundles src/console -> public/app (also: dev:console for Vite's dev server)
```

## License

Apache-2.0, see [LICENSE](./LICENSE).
