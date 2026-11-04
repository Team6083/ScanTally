import { describe, expect, it, vi } from 'vitest';
import { MissingConfigError, assertEnv, oidcAudience, parseClockSkewSeconds, roleConfig, type Env } from '../../src/shared/env';

const key = (fill: number, length = 32) => btoa(String.fromCharCode(...new Uint8Array(length).fill(fill)));

function validEnv(overrides: Record<string, string> = {}): Env {
  return {
    PUBLIC_BASE_URL: 'https://example.com',
    OIDC_ISSUER: 'https://idp.example.com',
    OIDC_CLIENT_ID: 'client',
    ALLOWED_ROLES: 'member',
    ADMIN_ROLES: 'admin',
    API_READ_ROLES: 'api-read',
    OIDC_AUDIENCE: 'aud',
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

describe('role and audience configuration', () => {
  it('parses comma-separated lists and drops blanks', () => {
    const cfg = roleConfig({ ALLOWED_ROLES: ' a, realm-b ,client:c,, ', ADMIN_ROLES: 'root' });
    expect(cfg).toEqual({ allowed: ['a', 'realm-b', 'client:c'], admin: ['root'], apiRead: [] });
  });

  it('treats an unset ALLOWED_ROLES as no restriction', () => {
    expect(roleConfig({ ADMIN_ROLES: 'root' }).allowed).toBeNull();
    expect(roleConfig({ ALLOWED_ROLES: '  ', ADMIN_ROLES: 'root' }).allowed).toBeNull();
  });

  it('falls back to the deprecated names, and the new names win', () => {
    expect(roleConfig({ ROLE_MEMBER: 'm', ROLE_ADMIN: 'a', ROLE_API_READ: 'r' })).toEqual({ allowed: ['m'], admin: ['a'], apiRead: ['r'] });
    expect(roleConfig({ ALLOWED_ROLES: 'new-m', ROLE_MEMBER: 'old-m', ADMIN_ROLES: 'new-a', ROLE_ADMIN: 'old-a' })).toMatchObject({
      allowed: ['new-m'],
      admin: ['new-a'],
    });
    expect(oidcAudience({ API_AUDIENCE: 'old' })).toBe('old');
    expect(oidcAudience({ OIDC_AUDIENCE: 'new', API_AUDIENCE: 'old' })).toBe('new');
  });

  it('still accepts a deployment that only has the deprecated names', () => {
    const old = validEnv({ ALLOWED_ROLES: '', ADMIN_ROLES: '', API_READ_ROLES: '', OIDC_AUDIENCE: '' });
    Object.assign(old, { ROLE_MEMBER: 'member', ROLE_ADMIN: 'admin', ROLE_API_READ: 'api-read', API_AUDIENCE: 'aud' });
    expect(() => assertEnv(old)).not.toThrow();
  });

  it('requires an audience and an admin role from either the new or the old name', () => {
    expect(() => assertEnv(validEnv({ OIDC_AUDIENCE: '' }))).toThrow(new MissingConfigError('OIDC_AUDIENCE'));
    expect(() => assertEnv(validEnv({ ADMIN_ROLES: '' }))).toThrow(new MissingConfigError('ADMIN_ROLES'));
  });

  it('does not require ALLOWED_ROLES or API_READ_ROLES', () => {
    expect(() => assertEnv(validEnv({ ALLOWED_ROLES: '', API_READ_ROLES: '' }))).not.toThrow();
  });

  it('logs which deprecated names are in use (once) and that nothing restricts the console', async () => {
    vi.resetModules();
    const fresh = await import('../../src/shared/env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = validEnv({ ALLOWED_ROLES: '' });
    Object.assign(env, { ROLE_ADMIN: 'old-admin' });
    fresh.assertEnv(env);
    fresh.assertEnv(env);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toEqual([
      expect.stringContaining('ROLE_ADMIN is still set; use ADMIN_ROLES (ADMIN_ROLES is set too and wins)'),
      expect.stringContaining('ALLOWED_ROLES is not set'),
    ]);
  });
});

describe('OIDC_CLOCK_SKEW', () => {
  it('defaults to 60 seconds and parses seconds and minutes', () => {
    expect(parseClockSkewSeconds(undefined)).toBe(60);
    expect(parseClockSkewSeconds('')).toBe(60);
    expect(parseClockSkewSeconds('90s')).toBe(90);
    expect(parseClockSkewSeconds('2m')).toBe(120);
    expect(parseClockSkewSeconds('45')).toBe(45);
  });

  it('rejects anything else with a named config error', () => {
    for (const bad of ['1h', '-5s', '1.5s', 'abc', '60 s']) {
      expect(() => parseClockSkewSeconds(bad)).toThrow(/OIDC_CLOCK_SKEW/);
    }
    expect(() => assertEnv(validEnv({ OIDC_CLOCK_SKEW: 'abc' }))).toThrow(MissingConfigError);
  });
});
