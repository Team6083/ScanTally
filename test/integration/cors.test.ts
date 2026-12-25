import { SELF, env } from 'cloudflare:test';
import { inject } from 'vitest';
import { describe, expect, it } from 'vitest';
import { importJWK, SignJWT } from 'jose';
import { roleClaims } from './roleClaims';

const ALLOWED = 'https://allowed.example';
const OTHER = 'https://other.example';

async function mintToken(roles: string[]) {
  const jwk = inject('mockOidcPrivateJwk');
  const key = await importJWK(jwk, 'RS256');
  return new SignJWT({ typ: 'Bearer', ...roleClaims(roles) })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
    .setIssuer(env.OIDC_ISSUER)
    .setAudience(env.OIDC_AUDIENCE)
    .setSubject('external-system')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

const preflight = (origin: string, path = '/api/v1/jobs') =>
  SELF.fetch(`https://example.com${path}`, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
  });

function accessControl(res: Response): string[] {
  return [...res.headers.keys()].filter((k) => k.startsWith('access-control-'));
}

describe('CORS on the external API', () => {
  it('answers a preflight from an allowed origin without a token', async () => {
    const res = await preflight(ALLOWED);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(res.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type, X-Request-ID');
    expect(res.headers.get('access-control-max-age')).toBe('600');
    expect(res.headers.get('vary')).toContain('Origin');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does not grant a preflight from another origin', async () => {
    const res = await preflight(OTHER);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-methods')).toBeNull();
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('adds allow-origin, expose-headers and Vary to an authenticated response', async () => {
    const token = await mintToken([env.API_READ_ROLES]);
    const res = await SELF.fetch('https://example.com/api/v1/jobs', { headers: { authorization: `Bearer ${token}`, origin: ALLOWED } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
    expect(res.headers.get('access-control-expose-headers')).toBe('X-App-Version, X-App-Commit, X-Request-ID');
    expect(res.headers.get('vary')).toContain('Origin');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does not grant a simple request from another origin', async () => {
    const token = await mintToken([env.API_READ_ROLES]);
    const res = await SELF.fetch('https://example.com/api/v1/jobs', { headers: { authorization: `Bearer ${token}`, origin: OTHER } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('keeps the headers on error responses (401, 403, 400, 404)', async () => {
    const unauth = await SELF.fetch('https://example.com/api/v1/jobs', { headers: { origin: ALLOWED } });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('access-control-allow-origin')).toBe(ALLOWED);
    expect(unauth.headers.get('access-control-expose-headers')).toContain('X-Request-ID');

    const wrongRole = await mintToken(['some-other-role']);
    const forbidden = await SELF.fetch('https://example.com/api/v1/jobs', { headers: { authorization: `Bearer ${wrongRole}`, origin: ALLOWED } });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get('access-control-allow-origin')).toBe(ALLOWED);

    const token = await mintToken([env.API_READ_ROLES]);
    const headers = { authorization: `Bearer ${token}`, origin: ALLOWED };
    const bad = await SELF.fetch('https://example.com/api/v1/jobs?status=bogus', { headers });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('access-control-allow-origin')).toBe(ALLOWED);

    const missing = await SELF.fetch('https://example.com/api/v1/jobs/does-not-exist', { headers });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('access-control-allow-origin')).toBe(ALLOWED);
  });

  it('adds the headers to a HEAD request and to an unmatched route', async () => {
    const token = await mintToken([env.API_READ_ROLES]);
    const head = await SELF.fetch('https://example.com/api/v1/jobs', { method: 'HEAD', headers: { authorization: `Bearer ${token}`, origin: ALLOWED } });
    expect(head.status).toBe(200);
    expect(head.headers.get('access-control-allow-origin')).toBe(ALLOWED);

    const missing = await SELF.fetch('https://example.com/api/v1/does-not-exist-route', { headers: { authorization: `Bearer ${token}`, origin: ALLOWED } });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('access-control-allow-origin')).toBe(ALLOWED);
  });

  it('does not treat an OPTIONS request without Origin as a preflight', async () => {
    const res = await SELF.fetch('https://example.com/api/v1/jobs', { method: 'OPTIONS' });
    expect(accessControl(res)).toEqual([]);
  });

  it('never adds CORS headers outside /api/v1', async () => {
    for (const path of ['/api/console/jobs', '/api/scan/session', '/auth/me']) {
      const get = await SELF.fetch(`https://example.com${path}`, { headers: { origin: ALLOWED }, redirect: 'manual' });
      expect(accessControl(get), `GET ${path}`).toEqual([]);
      const options = await preflight(ALLOWED, path);
      expect(accessControl(options), `OPTIONS ${path}`).toEqual([]);
    }
  });
});
