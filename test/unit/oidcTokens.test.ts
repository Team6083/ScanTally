import { SignJWT, createLocalJWKSet, errors as joseErrors, exportJWK, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { completeLogin, verifyTokenResponse } from '../../src/auth/oidcConsole';

const ISSUER = 'https://idp.example.com/realms/test';
const CLIENT = 'scantally-console';
const env = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: CLIENT };

let privateKey: CryptoKey;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k', alg: 'RS256' }] });
});

function sign(claims: Record<string, unknown>, opts: { exp?: string | number; alg?: string; key?: CryptoKey | Uint8Array } = {}) {
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: 'k' })
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '5m');
  return jwt.sign(opts.key ?? privateKey);
}

const idClaims = (extra: Record<string, unknown> = {}) => ({ sub: 'u1', aud: CLIENT, azp: CLIENT, nonce: 'n1', ...extra });
const accessClaims = (extra: Record<string, unknown> = {}) => ({ sub: 'u1', azp: CLIENT, ...extra });

async function verify(id: string | undefined, access: string, nonce: string | null = 'n1', requireIdToken = true) {
  return verifyTokenResponse(env, jwks, { id_token: id, access_token: access }, { requireIdToken, expectedNonce: nonce });
}

describe('verifyTokenResponse', () => {
  it('accepts valid tokens', async () => {
    const r = await verify(await sign(idClaims()), await sign(accessClaims()));
    expect(r.accessPayload.sub).toBe('u1');
  });

  it('accepts multiple audiences when azp is our client', async () => {
    await verify(await sign(idClaims({ aud: [CLIENT, 'other'] })), await sign(accessClaims()));
  });

  it('rejects multiple audiences without our azp', async () => {
    await expect(verify(await sign(idClaims({ aud: [CLIENT, 'other'], azp: undefined })), await sign(accessClaims()))).rejects.toThrow();
    await expect(verify(await sign(idClaims({ aud: [CLIENT, 'other'], azp: 'other' })), await sign(accessClaims()))).rejects.toThrow();
  });

  it('rejects wrong or missing audience', async () => {
    await expect(verify(await sign(idClaims({ aud: 'other' })), await sign(accessClaims()))).rejects.toThrow();
    await expect(verify(await sign(idClaims({ aud: undefined })), await sign(accessClaims()))).rejects.toThrow();
  });

  it('rejects a wrong issuer and an expired token', async () => {
    const wrongIss = await new SignJWT(idClaims()).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer('https://evil').setExpirationTime('5m').sign(privateKey);
    await expect(verify(wrongIss, await sign(accessClaims()))).rejects.toThrow();
    await expect(verify(await sign(idClaims(), { exp: Math.floor(Date.now() / 1000) - 3600 }), await sign(accessClaims()))).rejects.toThrow();
    await expect(verify(await sign(idClaims()), await sign(accessClaims(), { exp: Math.floor(Date.now() / 1000) - 3600 }))).rejects.toThrow();
  });

  it('tolerates the configured clock skew and no more', async () => {
    const verifyAccess = async (skew: string | undefined, expiredSecondsAgo: number) => {
      const access_token = await sign(accessClaims(), { exp: Math.floor(Date.now() / 1000) - expiredSecondsAgo });
      return verifyTokenResponse({ ...env, OIDC_CLOCK_SKEW: skew }, jwks, { access_token }, { requireIdToken: false, expectedNonce: null });
    };
    // Default 60s: a token that expired 30s ago passes, 120s ago does not.
    await expect(verifyAccess(undefined, 30)).resolves.toBeDefined();
    await expect(verifyAccess(undefined, 120)).rejects.toThrow();
    await expect(verifyAccess('5m', 120)).resolves.toBeDefined();
    await expect(verifyAccess('5s', 30)).rejects.toThrow();
  });

  it('rejects a nonce mismatch or missing nonce', async () => {
    await expect(verify(await sign(idClaims({ nonce: 'other' })), await sign(accessClaims()))).rejects.toThrow();
    await expect(verify(await sign(idClaims({ nonce: undefined })), await sign(accessClaims()))).rejects.toThrow();
  });

  it('never accepts an empty expected nonce, and an ID token without a nonce claim', async () => {
    await expect(verify(await sign(idClaims({ nonce: '' })), await sign(accessClaims()), '')).rejects.toThrow();
    await expect(verify(await sign(idClaims({ nonce: undefined })), await sign(accessClaims()), 'n1')).rejects.toThrow();
  });

  it('completeLogin refuses a login state without a nonce before contacting the IdP', async () => {
    const loginEnv = { ...env, OIDC_CLIENT_SECRET: 's', OIDC_ROLES_CLAIM: 'roles' };
    await expect(completeLogin(loginEnv, { code: 'c', redirectUri: 'r', codeVerifier: 'v', nonce: '' })).rejects.toMatchObject({
      status: 401,
    });
  });

  it('rejects malformed tokens as JWT errors (a rejection, not an infrastructure failure)', async () => {
    await expect(verify('garbage', await sign(accessClaims()))).rejects.toBeInstanceOf(joseErrors.JWTInvalid);
    await expect(verify(await sign(idClaims()), 'a.b.c')).rejects.toBeInstanceOf(joseErrors.JWTInvalid);
  });

  it('rejects an access token whose azp is not our client', async () => {
    await expect(verify(await sign(idClaims()), await sign(accessClaims({ azp: 'other' })))).rejects.toThrow();
    await expect(verify(await sign(idClaims()), await sign(accessClaims({ azp: undefined })))).rejects.toThrow();
  });

  it('rejects an access token whose sub differs from the ID token sub', async () => {
    await expect(verify(await sign(idClaims()), await sign(accessClaims({ sub: 'u2' })))).rejects.toThrow();
  });

  it('requires an ID token at login but not on refresh', async () => {
    await expect(verify(undefined, await sign(accessClaims()))).rejects.toThrow();
    const r = await verify(undefined, await sign(accessClaims()), null, false);
    expect(r.idPayload).toBeNull();
  });

  it('rejects HS256 tokens signed with a shared secret', async () => {
    const secret = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
    const hs = await sign(idClaims(), { alg: 'HS256', key: secret });
    await expect(verify(hs, await sign(accessClaims()))).rejects.toThrow();
    const hsAccess = await sign(accessClaims(), { alg: 'HS256', key: secret });
    await expect(verify(await sign(idClaims()), hsAccess)).rejects.toThrow();
  });

  it('rejects alg none tokens', async () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none' })}.${b64({ ...idClaims(), iss: ISSUER, exp: Math.floor(Date.now() / 1000) + 300 })}.`;
    await expect(verify(none, await sign(accessClaims()))).rejects.toThrow();
  });
});
