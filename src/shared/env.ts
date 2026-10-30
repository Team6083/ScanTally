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
  OIDC_ROLES_CLAIM: string;
  ROLE_MEMBER: string;
  ROLE_ADMIN: string;
  ROLE_API_READ: string;
  API_AUDIENCE: string;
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
  'OIDC_ROLES_CLAIM',
  'ROLE_MEMBER',
  'ROLE_ADMIN',
  'ROLE_API_READ',
  'API_AUDIENCE',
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

/** Throws MissingConfigError if a required var/secret is absent; callers turn this into a 500. */
export function assertEnv(env: Env): void {
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new MissingConfigError(key);
    }
  }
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
}

/** Substitutes "{client_id}" in a configured claim path, e.g. "resource_access.{client_id}.roles". */
export function rolesClaimPath(env: Pick<Env, 'OIDC_ROLES_CLAIM' | 'OIDC_CLIENT_ID'>): string {
  return env.OIDC_ROLES_CLAIM.replaceAll('{client_id}', env.OIDC_CLIENT_ID);
}
