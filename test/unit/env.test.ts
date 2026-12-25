import { describe, expect, it, vi } from 'vitest';
import { MissingConfigError, assertEnv, parseClockSkewSeconds, parseCorsOrigins, roleConfig, type Env } from '../../src/shared/env';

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

  it('treats an unset or blank ALLOWED_ROLES as no restriction', () => {
    expect(roleConfig({ ADMIN_ROLES: 'root' }).allowed).toBeNull();
    expect(roleConfig({ ALLOWED_ROLES: '  ', ADMIN_ROLES: 'root' }).allowed).toBeNull();
  });

  it('keeps only admins when ALLOWED_ROLES is set but lists nothing', () => {
    expect(roleConfig({ ALLOWED_ROLES: ',', ADMIN_ROLES: 'root' }).allowed).toEqual([]);
  });

  it('requires an audience and at least one admin role', () => {
    expect(() => assertEnv(validEnv({ OIDC_AUDIENCE: '' }))).toThrow(new MissingConfigError('OIDC_AUDIENCE'));
    expect(() => assertEnv(validEnv({ ADMIN_ROLES: '' }))).toThrow(new MissingConfigError('ADMIN_ROLES'));
    expect(() => assertEnv(validEnv({ ADMIN_ROLES: ' , ' }))).toThrow(/ADMIN_ROLES must list at least one role/);
  });

  it('does not read the old variable names any more', () => {
    const old = validEnv({ ADMIN_ROLES: '', OIDC_AUDIENCE: '' });
    Object.assign(old, { ROLE_ADMIN: 'admin', API_AUDIENCE: 'aud' });
    expect(() => assertEnv(old)).toThrow(MissingConfigError);
  });

  it('does not require ALLOWED_ROLES or API_READ_ROLES', () => {
    expect(() => assertEnv(validEnv({ ALLOWED_ROLES: '', API_READ_ROLES: '' }))).not.toThrow();
  });

  it('logs once that nothing restricts the console when ALLOWED_ROLES is unset', async () => {
    vi.resetModules();
    const fresh = await import('../../src/shared/env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh.assertEnv(validEnv({ ALLOWED_ROLES: '' }));
    fresh.assertEnv(validEnv({ ALLOWED_ROLES: '' }));
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toEqual([expect.stringContaining('ALLOWED_ROLES is not set')]);
  });

  it('warns once when a role is in both API_READ_ROLES and ALLOWED_ROLES or ADMIN_ROLES', async () => {
    vi.resetModules();
    const fresh = await import('../../src/shared/env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh.assertEnv(validEnv({ ALLOWED_ROLES: 'member', ADMIN_ROLES: 'root', API_READ_ROLES: 'svc,member' }));
    fresh.assertEnv(validEnv({ ALLOWED_ROLES: 'member', ADMIN_ROLES: 'root', API_READ_ROLES: 'svc,member' }));
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toEqual([expect.stringMatching(/API_READ_ROLES overlaps.*member/)]);
  });

  it('stays silent about overlap when the role lists are disjoint', async () => {
    vi.resetModules();
    const fresh = await import('../../src/shared/env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh.assertEnv(validEnv({ ALLOWED_ROLES: 'member', ADMIN_ROLES: 'root', API_READ_ROLES: 'svc' }));
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toEqual([]);
  });

  it('stays silent when ALLOWED_ROLES is set', async () => {
    vi.resetModules();
    const fresh = await import('../../src/shared/env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh.assertEnv(validEnv());
    const count = warn.mock.calls.length;
    warn.mockRestore();
    expect(count).toBe(0);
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

describe('CORS_ALLOWED_ORIGINS', () => {
  it('is disabled when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toBeNull();
    expect(parseCorsOrigins('')).toBeNull();
    expect(parseCorsOrigins('   ')).toBeNull();
  });

  it('parses a trimmed list of exact origins', () => {
    expect(parseCorsOrigins('https://a.example')).toEqual(['https://a.example']);
    expect(parseCorsOrigins(' https://a.example , http://localhost:5173 ')).toEqual(['https://a.example', 'http://localhost:5173']);
    expect(parseCorsOrigins('http://[::1]:5173')).toEqual(['http://[::1]:5173']);
  });

  it('accepts a lone *', () => {
    expect(parseCorsOrigins('*')).toBe('any');
    expect(parseCorsOrigins(' * ')).toBe('any');
  });

  it('rejects anything that is not an exact origin, or * mixed with others', () => {
    for (const bad of [
      'https://a.example/path',
      'https://a.example/',
      'https://a.example?x=1',
      'https://a.example#f',
      'https://user@a.example',
      'ftp://a.example',
      'a.example',
      'https://ok.example,https://a.example/',
      '*,https://a.example',
      'https://*.example.com',
      '*.example.com',
      'https://A.example',
      'https://a.example:443',
      'https://a.example,',
      'https://a.example,,https://b.example',
      ',https://a.example',
    ]) {
      expect(() => parseCorsOrigins(bad), bad).toThrow(/CORS_ALLOWED_ORIGINS/);
    }
    expect(() => parseCorsOrigins('https://*.example.com')).toThrow(/subdomain wildcards are not supported/);
    expect(() => assertEnv(validEnv({ CORS_ALLOWED_ORIGINS: 'https://a.example/' }))).toThrow(MissingConfigError);
  });
});

describe('assertEnv PART_FINDER_URL', () => {
  it('is optional', () => {
    expect(() => assertEnv(validEnv({ PART_FINDER_URL: '' }))).not.toThrow();
  });

  it('fails as config_error when it is not https', () => {
    expect(() => assertEnv(validEnv({ PART_FINDER_URL: 'http://pf.example.com' }))).toThrow(MissingConfigError);
  });

  it('accepts http when a VPC service is bound', () => {
    const PART_FINDER = { fetch: async () => new Response() } as unknown as Fetcher;
    expect(() => assertEnv({ ...validEnv({ PART_FINDER_URL: 'http://pf.internal:8000' }), PART_FINDER })).not.toThrow();
  });
});
