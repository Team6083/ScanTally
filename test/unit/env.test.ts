import { describe, expect, it } from 'vitest';
import { MissingConfigError, assertEnv, type Env } from '../../src/shared/env';

const key = (fill: number, length = 32) => btoa(String.fromCharCode(...new Uint8Array(length).fill(fill)));

function validEnv(overrides: Record<string, string> = {}): Env {
  return {
    PUBLIC_BASE_URL: 'https://example.com',
    OIDC_ISSUER: 'https://idp.example.com',
    OIDC_CLIENT_ID: 'client',
    OIDC_ROLES_CLAIM: 'roles',
    ROLE_MEMBER: 'member',
    ROLE_ADMIN: 'admin',
    ROLE_API_READ: 'api-read',
    API_AUDIENCE: 'aud',
    OIDC_CLIENT_SECRET: 'secret',
    SESSION_SIGNING_KEY: key(1),
    OAUTH_STATE_KEY: key(2),
    TOKEN_ENC_KEY: key(3),
    ...overrides,
  } as unknown as Env;
}

describe('assertEnv key material', () => {
  it('accepts valid keys', () => {
    expect(() => assertEnv(validEnv())).not.toThrow();
  });

  it.each(['SESSION_SIGNING_KEY', 'OAUTH_STATE_KEY'])('names %s when it is missing', (name) => {
    expect(() => assertEnv(validEnv({ [name]: '' }))).toThrow(new MissingConfigError(name));
  });

  it.each(['SESSION_SIGNING_KEY', 'OAUTH_STATE_KEY'])('rejects %s that is not base64', (name) => {
    expect(() => assertEnv(validEnv({ [name]: 'not base64!!' }))).toThrow(/must be base64/);
  });

  it.each(['SESSION_SIGNING_KEY', 'OAUTH_STATE_KEY'])('requires %s to be exactly 32 bytes', (name) => {
    expect(() => assertEnv(validEnv({ [name]: key(9, 31) }))).toThrow(new RegExp(`${name} must decode to exactly 32 bytes`));
    expect(() => assertEnv(validEnv({ [name]: key(9, 32) }))).not.toThrow();
    expect(() => assertEnv(validEnv({ [name]: key(9, 33) }))).toThrow(new RegExp(`${name} must decode to exactly 32 bytes`));
  });

  it('rejects the same value used for two purposes', () => {
    expect(() => assertEnv(validEnv({ OAUTH_STATE_KEY: key(1) }))).toThrow(/OAUTH_STATE_KEY must differ from SESSION_SIGNING_KEY/);
    expect(() => assertEnv(validEnv({ TOKEN_ENC_KEY: key(2) }))).toThrow(/TOKEN_ENC_KEY must differ from OAUTH_STATE_KEY/);
  });
});
