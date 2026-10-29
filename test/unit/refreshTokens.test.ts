import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { refreshTokens } from '../../src/auth/oidcConsole';

const CLIENT = 'scantally-console';
let n = 0;
let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k', alg: 'RS256' };
});

afterEach(() => vi.unstubAllGlobals());

interface Idp {
  issuer: string;
  env: { OIDC_ISSUER: string; OIDC_CLIENT_ID: string; OIDC_CLIENT_SECRET: string; OIDC_ROLES_CLAIM: string };
}

/** A fake IdP behind a stubbed fetch; the issuer is unique so jose's JWKS and discovery caches never leak between tests. */
function idp(options: { token: () => Response | Promise<Response>; jwks?: () => Response | Promise<Response> }): Idp {
  const issuer = `https://idp-${++n}.example.com/realms/t`;
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
    }
    if (url === `${issuer}/token`) return options.token();
    if (url === `${issuer}/jwks`) return options.jwks ? options.jwks() : Response.json({ keys: [publicJwk] });
    return new Response('not found', { status: 404 });
  });
  return { issuer, env: { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: CLIENT, OIDC_CLIENT_SECRET: 's', OIDC_ROLES_CLAIM: 'roles' } };
}

function jwt(issuer: string, claims: Record<string, unknown>) {
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(issuer).setExpirationTime('5m').sign(privateKey);
}

function tokenBody(access: string, extra: Record<string, unknown> = {}) {
  return Response.json({ access_token: access, token_type: 'Bearer', expires_in: 300, refresh_token: 'rt2', ...extra });
}

describe('refreshTokens', () => {
  it('accepts a valid refresh response', async () => {
    let issuer = '';
    const fake = idp({ token: async () => tokenBody(await jwt(issuer, { sub: 'u', azp: CLIENT })) });
    issuer = fake.issuer;
    const result = await refreshTokens(fake.env, 'rt1');
    expect(result).toMatchObject({ ok: true, identity: { sub: 'u' } });
  });

  it('rejects an access token without azp', async () => {
    let issuer = '';
    const fake = idp({ token: async () => tokenBody(await jwt(issuer, { sub: 'u' })) });
    issuer = fake.issuer;
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('rejects a malformed access token', async () => {
    const fake = idp({ token: () => tokenBody('not-a-jwt') });
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('rejects a returned ID token whose sub differs from the access token', async () => {
    let issuer = '';
    const fake = idp({
      token: async () =>
        tokenBody(await jwt(issuer, { sub: 'u', azp: CLIENT }), {
          id_token: await jwt(issuer, { sub: 'other', aud: CLIENT, azp: CLIENT }),
        }),
    });
    issuer = fake.issuer;
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('rejects a 200 response that is not JSON', async () => {
    const fake = idp({ token: () => new Response('<html>', { status: 200 }) });
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('stays transient when the JWKS endpoint fails (HTTP error)', async () => {
    let issuer = '';
    const fake = idp({
      token: async () => tokenBody(await jwt(issuer, { sub: 'u', azp: CLIENT })),
      jwks: () => new Response('boom', { status: 503 }),
    });
    issuer = fake.issuer;
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('stays transient when the JWKS fetch throws (network error)', async () => {
    let issuer = '';
    const fake = idp({
      token: async () => tokenBody(await jwt(issuer, { sub: 'u', azp: CLIENT })),
      jwks: () => {
        throw new TypeError('fetch failed');
      },
    });
    issuer = fake.issuer;
    expect(await refreshTokens(fake.env, 'rt1')).toEqual({ ok: false, reason: 'unavailable' });
  });
});
