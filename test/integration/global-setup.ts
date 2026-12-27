import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { SignJWT, exportJWK, generateKeyPair, importJWK } from 'jose';
import { roleClaims } from './roleClaims';

const TEST_KID = 'test-key';
const CONSOLE_CLIENT_ID = 'scantally-console';
/** Must match PART_FINDER_API_KEY in vitest.config.ts. */
const PART_FINDER_API_KEY = 'test-part-finder-key';
/** What the mock IdP issues to the service account and the mock partbook accepts. */
const SERVICE_TOKEN = 'mock-service-token';


interface GlobalSetupContext {
  provide: (key: string, value: unknown) => void;
}

type RefreshMode = 'ok' | 'revoked' | 'down';

interface SubState {
  mode: RefreshMode;
  /** Overrides the roles encoded in the refresh token (simulates a role change at the IdP). */
  roles: string[] | null;
  /** Delay before answering, to make concurrent refreshes overlap. */
  delayMs: number;
  /** Refresh calls received; tests assert on this to prove only one request hit the IdP. */
  calls: number;
  /** Highest refresh token generation issued; older generations are rejected (rotation). */
  generation: number;
  /** Profile claims put in the ID token issued for an authorization code (null = claim omitted). */
  name: string | null;
  picture: string | null;
  avatarUrl: string | null;
  /** Extra/overriding claims for the tokens issued at login (a key set to null is removed). */
  idClaims: Record<string, unknown>;
  accessClaims: Record<string, unknown>;
  /** Makes refresh responses carry an undecodable access token. */
  malformedAccess: boolean;
}

/**
 * A minimal local OIDC provider (discovery, JWKS, authorization_code and refresh_token grants) for integration
 * tests. Runs in Node (outside the Workers runtime); its port and the signing key are handed to
 * the Workers pool via Vitest's provide()/inject() so test files can mint their own tokens.
 *
 * Authorization codes look like "code|<sub>|<roles csv>|<key>"; exchanging one returns an ID token carrying the
 * profile claims set through /__control. Refresh tokens look like "rt|<sub>|<roles csv>|<generation>|<key>" and rotate on every use. State
 * is kept per <key> (one per test session, so tests and test files never share a rotation chain).
 * Tests steer behavior through POST /__control and read counters from GET /__stats?key=.
 */
function withOverrides(base: Record<string, unknown>, extra: Record<string, unknown>) {
  const merged = { ...base, ...extra };
  for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
  return merged;
}

export default async function setup({ provide }: GlobalSetupContext) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: TEST_KID, alg: 'RS256', use: 'sig' };
  const privateJwk = { ...(await exportJWK(privateKey)), kid: TEST_KID, alg: 'RS256', use: 'sig' };
  const signingKey = await importJWK(privateJwk, 'RS256');

  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const issuer = `http://127.0.0.1:${port}`;

  const states = new Map<string, SubState>();
  const stateFor = (sub: string): SubState => {
    let state = states.get(sub);
    if (!state) {
      state = { mode: 'ok', roles: null, delayMs: 0, calls: 0, generation: 0, name: null, picture: null, avatarUrl: null, idClaims: {}, accessClaims: {}, malformedAccess: false };
      states.set(sub, state);
    }
    return state;
  };

  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };

  server.on('request', async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);

    if (url.pathname === '/.well-known/openid-configuration') {
      json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
      return;
    }
    if (url.pathname === '/jwks') {
      json(res, 200, { keys: [publicJwk] });
      return;
    }

    if (url.pathname === '/__control' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req)) as Partial<SubState> & { key: string };
      const state = stateFor(body.key);
      if (body.mode !== undefined) state.mode = body.mode;
      if (body.roles !== undefined) state.roles = body.roles;
      if (body.delayMs !== undefined) state.delayMs = body.delayMs;
      if (body.name !== undefined) state.name = body.name;
      if (body.picture !== undefined) state.picture = body.picture;
      if (body.avatarUrl !== undefined) state.avatarUrl = body.avatarUrl;
      if (body.idClaims !== undefined) state.idClaims = body.idClaims;
      if (body.accessClaims !== undefined) state.accessClaims = body.accessClaims;
      if (body.malformedAccess !== undefined) state.malformedAccess = body.malformedAccess;
      json(res, 200, state);
      return;
    }
    if (url.pathname === '/__stats') {
      json(res, 200, stateFor(url.searchParams.get('key') ?? ''));
      return;
    }

    // A stand-in for part-finder's GET /api/v1/lookup (see src/worker/partFinder.ts).
    if (url.pathname === '/part-finder/api/v1/lookup') {
      if (req.headers['x-api-key'] !== PART_FINDER_API_KEY) {
        json(res, 401, { error: { code: 'unauthenticated', message: 'A valid API key is required.', details: {} } });
        return;
      }
      const q = url.searchParams.get('q') ?? '';
      if (q === '722787604379') {
        const item = { query: q, status: 'ok', fetchedAt: '2026-12-27T08:00:00Z', stale: false, error: null };
        json(res, 200, {
          items: [
            { ...item, name: 'Hyper Hub', sku: '1310-0016-0008', price: '6.99', inStock: true, stockStatus: 'in_stock', source: 'bigcommerce', url: 'https://www.gobilda.com/hyper-hub/' },
            { ...item, name: 'Bad link', sku: 'X-1', price: '', inStock: null, stockStatus: 'unknown', source: 'x', url: 'javascript:alert(1)', stale: true },
          ],
        });
      } else if (q === '500000000000') {
        json(res, 503, { error: { code: 'upstream_unavailable', message: 'upstream unavailable', details: {} } });
      } else if (/^\d{12,14}$/.test(q)) {
        json(res, 404, { error: { code: 'not_found', message: 'not found', details: {} } });
      } else {
        const fields = [{ field: 'q', code: 'invalid', message: 'Unsupported input.' }];
        json(res, 400, { error: { code: 'invalid_request', message: 'The request is invalid.', details: { fields } } });
      }
      return;
    }

    // A stand-in for partbook's GET /api/v1/supplier-parts, in two pages (see src/worker/partbook.ts).
    if (url.pathname === '/partbook/api/v1/supplier-parts') {
      if (req.headers.authorization !== `Bearer ${SERVICE_TOKEN}`) {
        json(res, 401, { error: { code: 'unauthenticated', message: 'no' } });
        return;
      }
      const item = (sku: string | null, name: string, status = 'active') => ({ id: 'x', sku, status: 'active', part: { id: 'p', name, status } });
      json(res, 200, url.searchParams.get('cursor') === 'page2'
        ? { items: [item('PB-2', 'Gear, 20T "steel"'), item('PB-3', 'Retired', 'inactive')], nextCursor: null }
        : { items: [item('PB-1', 'New part name'), item(null, 'URL only')], nextCursor: 'page2' });
      return;
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readBody(req));
      if (form.get('grant_type') === 'client_credentials') {
        const ok = req.headers.authorization === `Basic ${btoa(`test-service-client:${encodeURIComponent(btoa('test-service-secret'))}`)}`;
        json(res, ok ? 200 : 401, ok ? { access_token: SERVICE_TOKEN, token_type: 'Bearer', expires_in: 300 } : { error: 'invalid_client' });
        return;
      }
      if (form.get('grant_type') === 'authorization_code') {
        const [prefix, sub, rolesCsv, key, nonce] = (form.get('code') ?? '').split('|');
        if (prefix !== 'code' || !sub || !key) {
          json(res, 400, { error: 'invalid_grant' });
          return;
        }
        const state = stateFor(key);
        const roles = state.roles ?? rolesCsv?.split(',').filter(Boolean) ?? [];
        const accessToken = await new SignJWT(
          withOverrides({ sub, azp: CONSOLE_CLIENT_ID, ...roleClaims(roles) }, state.accessClaims),
        )
          .setProtectedHeader({ alg: 'RS256', kid: TEST_KID })
          .setIssuer(issuer)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(signingKey);
        const claims: Record<string, unknown> = { sub, aud: CONSOLE_CLIENT_ID, azp: CONSOLE_CLIENT_ID };
        if (nonce) claims.nonce = nonce;
        if (state.name !== null) claims.name = state.name;
        if (state.picture !== null) claims.picture = state.picture;
        if (state.avatarUrl !== null) claims.avatar_url = state.avatarUrl;
        const idToken = await new SignJWT(withOverrides(claims, state.idClaims))
          .setProtectedHeader({ alg: 'RS256', kid: TEST_KID })
          .setIssuer(issuer)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(signingKey);
        json(res, 200, {
          access_token: accessToken,
          id_token: idToken,
          token_type: 'Bearer',
          expires_in: 300,
          refresh_token: `rt|${sub}|${rolesCsv ?? ''}|0|${key}`,
          refresh_expires_in: 1800,
        });
        return;
      }
      if (form.get('grant_type') !== 'refresh_token') {
        json(res, 400, { error: 'unsupported_grant_type' });
        return;
      }
      const [prefix, sub, rolesCsv, generation, key] = (form.get('refresh_token') ?? '').split('|');
      if (prefix !== 'rt' || !sub) {
        json(res, 400, { error: 'invalid_grant' });
        return;
      }
      const state = stateFor(key ?? sub);
      state.calls += 1;
      if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.mode === 'down') {
        json(res, 503, { error: 'temporarily_unavailable' });
        return;
      }
      // Rotation: a refresh token is good once; replaying an older generation is a revocation signal.
      if (state.mode === 'revoked' || Number(generation) < state.generation) {
        json(res, 400, { error: 'invalid_grant', error_description: 'Session not active' });
        return;
      }
      state.generation = Number(generation) + 1;
      const roles = state.roles ?? rolesCsv?.split(',').filter(Boolean) ?? [];
      const accessToken = await new SignJWT(
        withOverrides({ sub, azp: CONSOLE_CLIENT_ID, ...roleClaims(roles) }, state.accessClaims),
      )
        .setProtectedHeader({ alg: 'RS256', kid: TEST_KID })
        .setIssuer(issuer)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(signingKey);
      json(res, 200, {
        access_token: state.malformedAccess ? 'not-a-jwt' : accessToken,
        token_type: 'Bearer',
        expires_in: 300,
        refresh_token: `rt|${sub}|${rolesCsv ?? ''}|${state.generation}|${key ?? sub}`,
        refresh_expires_in: 1800,
      });
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  provide('mockOidcIssuer', issuer);
  provide('mockOidcPrivateJwk', privateJwk);

  return async () => {
    await new Promise((resolve) => server.close(resolve));
  };
}
