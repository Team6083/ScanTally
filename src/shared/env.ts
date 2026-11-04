import { base64StdToBytes } from '../auth/base64';

/** Worker bindings/vars/secrets. */
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  RATE_LIMIT_SCAN: RateLimit;
  RATE_LIMIT_BAD_TOKEN: RateLimit;

  PUBLIC_BASE_URL: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  /** Optional claim path for roles; defaults to "resource_access.{client_id}.roles". */
  OIDC_ROLES_CLAIM?: string;
  /** Comma-separated roles that may use the console; unset = any logged-in user. */
  ALLOWED_ROLES?: string;
  /** Comma-separated admin roles. Admin implies ALLOWED_ROLES. */
  ADMIN_ROLES?: string;
  /** Comma-separated roles that may call the external API. */
  API_READ_ROLES?: string;
  /** "aud" that external API bearer tokens must contain. */
  OIDC_AUDIENCE?: string;
  /** Clock skew tolerated when checking exp/nbf, e.g. "60s" or "2m". Defaults to 60s. */
  OIDC_CLOCK_SKEW?: string;
  /** @deprecated Use ALLOWED_ROLES. */
  ROLE_MEMBER?: string;
  /** @deprecated Use ADMIN_ROLES. */
  ROLE_ADMIN?: string;
  /** @deprecated Use API_READ_ROLES. */
  ROLE_API_READ?: string;
  /** @deprecated Use OIDC_AUDIENCE. */
  API_AUDIENCE?: string;
  /** Optional comma-separated JWT signature algorithm allow-list (asymmetric only); defaults to RS256. */
  OIDC_JWT_ALGS?: string;

  OIDC_CLIENT_SECRET: string;
  SESSION_SIGNING_KEY: string;
  OAUTH_STATE_KEY: string;
  TOKEN_ENC_KEY: string;
}

/** Keys that must be base64 and decode to exactly 32 bytes; each one serves a single purpose. */
const KEY_MATERIAL_KEYS: Array<keyof Env> = ['SESSION_SIGNING_KEY', 'OAUTH_STATE_KEY'];

const REQUIRED_KEYS: Array<keyof Env> = [
  'PUBLIC_BASE_URL',
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'SESSION_SIGNING_KEY',
  'OAUTH_STATE_KEY',
  'TOKEN_ENC_KEY',
];

/** Signature algorithms the verifiers may be configured to accept: asymmetric only (never none/HS*). */
export const ASYMMETRIC_JWT_ALGS = [
  'RS256', 'RS384', 'RS512',
  'PS256', 'PS384', 'PS512',
  'ES256', 'ES384', 'ES512',
  'EdDSA',
];
export const DEFAULT_JWT_ALGS = ['RS256'];

export class MissingConfigError extends Error {
  constructor(
    public readonly key: string,
    public readonly reason?: string,
  ) {
    super(reason ? `Invalid configuration: ${key} ${reason}` : `Missing required configuration: ${key}`);
  }
}

/** A configuration value is present but unusable; reported like a missing one (HTTP 500 config_error). */
export class InvalidConfigError extends MissingConfigError {
  constructor(key: string, detail: string) {
    super(key, detail);
  }
}

/**
 * Parses OIDC_JWT_ALGS strictly: unset/empty means the default (RS256); otherwise every
 * comma-separated entry must be a recognised asymmetric algorithm, so a typo fails loudly
 * instead of silently narrowing or widening what is accepted.
 */
export function parseJwtAlgs(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return DEFAULT_JWT_ALGS;
  const algs = value.split(',').map((alg) => alg.trim());
  for (const alg of algs) {
    if (!ASYMMETRIC_JWT_ALGS.includes(alg)) {
      throw new InvalidConfigError(
        'OIDC_JWT_ALGS',
        `unsupported algorithm "${alg}" (allowed: ${ASYMMETRIC_JWT_ALGS.join(', ')})`,
      );
    }
  }
  return algs;
}

export const DEFAULT_CLOCK_SKEW_SECONDS = 60;

/** Parses OIDC_CLOCK_SKEW ("60s", "2m", or bare seconds) into seconds; unset/empty means 60s. */
export function parseClockSkewSeconds(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_CLOCK_SKEW_SECONDS;
  const match = /^(\d+)(s|m)?$/.exec(value.trim());
  if (!match) throw new InvalidConfigError('OIDC_CLOCK_SKEW', `must look like "60s" or "2m", got "${value}"`);
  return Number(match[1]) * (match[2] === 'm' ? 60 : 1);
}

/** Splits a comma-separated role list; blank entries are dropped. */
export function parseRoleList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((r) => r.trim()).filter((r) => r.length > 0);
}

const isSet = (value: string | undefined): value is string => typeof value === 'string' && value.trim() !== '';

export interface RoleConfig {
  /** Roles that may use the console; null means no restriction. */
  allowed: string[] | null;
  admin: string[];
  apiRead: string[];
}

/** New names win; the old ROLE_* names are still read when the new one is not set. */
export function roleConfig(env: Pick<Env, 'ALLOWED_ROLES' | 'ADMIN_ROLES' | 'API_READ_ROLES' | 'ROLE_MEMBER' | 'ROLE_ADMIN' | 'ROLE_API_READ'>): RoleConfig {
  const pick = (current: string | undefined, legacy: string | undefined) => parseRoleList(isSet(current) ? current : legacy);
  const allowed = isSet(env.ALLOWED_ROLES) ? env.ALLOWED_ROLES : env.ROLE_MEMBER;
  return {
    allowed: isSet(allowed) ? parseRoleList(allowed) : null,
    admin: pick(env.ADMIN_ROLES, env.ROLE_ADMIN),
    apiRead: pick(env.API_READ_ROLES, env.ROLE_API_READ),
  };
}

export function oidcAudience(env: Pick<Env, 'OIDC_AUDIENCE' | 'API_AUDIENCE'>): string {
  return isSet(env.OIDC_AUDIENCE) ? env.OIDC_AUDIENCE : (env.API_AUDIENCE as string);
}

const DEPRECATED_NAMES: Array<[old: keyof Env, replacement: keyof Env]> = [
  ['ROLE_MEMBER', 'ALLOWED_ROLES'],
  ['ROLE_ADMIN', 'ADMIN_ROLES'],
  ['ROLE_API_READ', 'API_READ_ROLES'],
  ['API_AUDIENCE', 'OIDC_AUDIENCE'],
];
let warnedDeprecated = false;

/** Logs once per isolate which deprecated variables are still in use. */
function warnDeprecated(env: Env): void {
  if (warnedDeprecated) return;
  warnedDeprecated = true;
  for (const [old, replacement] of DEPRECATED_NAMES) {
    if (!isSet(env[old] as string | undefined)) continue;
    const shadowed = isSet(env[replacement] as string | undefined);
    console.warn(
      `Deprecated configuration: ${old} is still set; use ${replacement}` + (shadowed ? ` (${replacement} is set too and wins)` : ''),
    );
  }
  if (roleConfig(env).allowed === null) console.warn('ALLOWED_ROLES is not set: every logged-in user can use the console');
}

/** Throws MissingConfigError if a required var/secret is absent; callers turn this into a 500. */
export function assertEnv(env: Env): void {
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new MissingConfigError(key);
    }
  }
  // The audience and the admin roles have no safe default, so one of the new or old name must be set.
  if (!isSet(env.OIDC_AUDIENCE) && !isSet(env.API_AUDIENCE)) throw new MissingConfigError('OIDC_AUDIENCE');
  if (roleConfig(env).admin.length === 0) throw new MissingConfigError('ADMIN_ROLES');
  for (const key of KEY_MATERIAL_KEYS) {
    let bytes: Uint8Array;
    try {
      bytes = base64StdToBytes(env[key] as string);
    } catch {
      throw new MissingConfigError(key, 'must be base64');
    }
    if (bytes.length !== 32) throw new MissingConfigError(key, 'must decode to exactly 32 bytes');
  }
  // One key, one purpose: reusing a value across purposes defeats the key separation.
  const distinct: Array<keyof Env> = [...KEY_MATERIAL_KEYS, 'TOKEN_ENC_KEY'];
  for (const [i, key] of distinct.entries()) {
    const other = distinct.slice(0, i).find((k) => env[k] === env[key]);
    if (other) throw new MissingConfigError(key, `must differ from ${other}`);
  }
  parseJwtAlgs(env.OIDC_JWT_ALGS);
  parseClockSkewSeconds(env.OIDC_CLOCK_SKEW);
  warnDeprecated(env);
}

/** Substitutes "{client_id}" in a configured claim path, e.g. "resource_access.{client_id}.roles". */
export function rolesClaimPath(env: Pick<Env, 'OIDC_ROLES_CLAIM' | 'OIDC_CLIENT_ID'>): string {
  return (env.OIDC_ROLES_CLAIM || 'resource_access.{client_id}.roles').replaceAll('{client_id}', env.OIDC_CLIENT_ID);
}
