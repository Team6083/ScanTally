import { describe, expect, it } from 'vitest';
import { allowedJwtAlgs } from '../../src/auth/jwtPolicy';
import { MissingConfigError, assertEnv, parseJwtAlgs, type Env } from '../../src/shared/env';

describe('OIDC_JWT_ALGS parsing', () => {
  it('defaults to RS256 when unset or blank', () => {
    expect(parseJwtAlgs(undefined)).toEqual(['RS256']);
    expect(parseJwtAlgs('')).toEqual(['RS256']);
    expect(parseJwtAlgs('   ')).toEqual(['RS256']);
    expect(allowedJwtAlgs({})).toEqual(['RS256']);
  });

  it('replaces the default with the listed algorithms (trimmed)', () => {
    expect(parseJwtAlgs('ES256')).toEqual(['ES256']);
    expect(parseJwtAlgs(' RS256 , ES256,EdDSA ')).toEqual(['RS256', 'ES256', 'EdDSA']);
  });

  it.each([',', 'none', 'HS256', 'es256', 'ES265', 'ES256,HS256', 'RS256,,ES256', 'RS256 ES256'])(
    'refuses %j instead of silently falling back or dropping entries',
    (value) => {
      expect(() => parseJwtAlgs(value)).toThrow(MissingConfigError);
      expect(() => allowedJwtAlgs({ OIDC_JWT_ALGS: value })).toThrow(/OIDC_JWT_ALGS/);
    },
  );

  it('names the bad entry', () => {
    expect(() => parseJwtAlgs('ES256,HS256')).toThrow(/"HS256"/);
  });

  it('is validated by assertEnv like other config', () => {
    const base = Object.fromEntries(
      [
        'PUBLIC_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_ROLES_CLAIM', 'ROLE_MEMBER', 'ROLE_ADMIN',
        'ROLE_API_READ', 'API_AUDIENCE', 'OIDC_CLIENT_SECRET',
      ].map((k) => [k, 'x']),
    ) as unknown as Env;
    // Key material must be 32 base64 bytes and distinct per purpose.
    base.SESSION_SIGNING_KEY = btoa('a'.repeat(32));
    base.OAUTH_STATE_KEY = btoa('b'.repeat(32));
    base.TOKEN_ENC_KEY = btoa('c'.repeat(32));
    expect(() => assertEnv(base)).not.toThrow();
    expect(() => assertEnv({ ...base, OIDC_JWT_ALGS: 'ES256' })).not.toThrow();
    expect(() => assertEnv({ ...base, OIDC_JWT_ALGS: 'HS256' })).toThrow(MissingConfigError);
  });
});
