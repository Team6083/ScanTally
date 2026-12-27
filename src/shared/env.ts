import { base64StdToBytes } from '../auth/base64';

/** Worker bindings/vars/secrets. */
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  RATE_LIMIT_SCAN: RateLimit;
  RATE_LIMIT_BAD_TOKEN: RateLimit;

  /** Release version and git commit of this deploy, injected by the deploy workflow; echoed in X-App-Version / X-App-Commit. */
  APP_VERSION?: string;
  APP_COMMIT?: string;

  PUBLIC_BASE_URL: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  /** "aud" that external API bearer tokens must contain. */
  OIDC_AUDIENCE: string;
  /** Comma-separated roles that may use the console ("role" = realm role, "client-id:role" = client role); unset = any logged-in user. */
  ALLOWED_ROLES?: string;
  /** Comma-separated admin roles, same syntax. Admin implies ALLOWED_ROLES. */
  ADMIN_ROLES: string;
  /** Comma-separated roles that may call the external API, same syntax. */
  API_READ_ROLES?: string;
  /** Clock skew tolerated when checking exp/nbf, e.g. "60s" or "2m". Defaults to 60s. */
  OIDC_CLOCK_SKEW?: string;
  /** Optional comma-separated exact origins (or a lone "*") allowed to call the external API (/api/v1) from a browser; unset = CORS off. */
  CORS_ALLOWED_ORIGINS?: string;
  /** Optional comma-separated JWT signature algorithm allow-list (asymmetric only); defaults to RS256. */
  OIDC_JWT_ALGS?: string;

  /** Optional base URL of a part-finder server (e.g. "https://part-finder.example.com"); unset = lookup disabled. */
  PART_FINDER_URL?: string;
  /** Optional secret sent as X-API-Key to part-finder. */
  PART_FINDER_API_KEY?: string;
  /** Optional Workers VPC service binding to part-finder; when bound, lookups go through it and PART_FINDER_URL may be plain http. */
  PART_FINDER?: Fetcher;

  /** Optional base URL of a partbook server (without /api/v1) to import the SKU reference list from; needs the service account below. */
  PARTBOOK_BASE_URL?: string;
  /** Limit of each HTTP call of the partbook import, e.g. "5s" or "500ms". Defaults to 5s. */
  PARTBOOK_TIMEOUT?: string;
  /** Optional Workers VPC service binding to partbook; when bound, PARTBOOK_BASE_URL may be plain http. */
  PARTBOOK?: Fetcher;
  /** Client ID and secret of the service account for outbound calls (client credentials at OIDC_ISSUER). */
  OIDC_SERVICE_CLIENT_ID?: string;
  OIDC_SERVICE_CLIENT_SECRET?: string;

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
  'OIDC_AUDIENCE',
  'ADMIN_ROLES',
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

/** Result of parsing CORS_ALLOWED_ORIGINS: null = CORS disabled, 'any' = "*", otherwise the exact origins. */
export type CorsOrigins = null | 'any' | string[];

/**
 * Parses CORS_ALLOWED_ORIGINS strictly: unset/empty disables CORS; a lone "*" allows any origin
 * (safe because credentials are never allowed); otherwise every entry must be an exact http(s)
 * origin (scheme, host, optional port; no path, query, fragment, userinfo or trailing slash).
 */
export function parseCorsOrigins(value: string | undefined): CorsOrigins {
  if (value === undefined || value.trim() === '') return null;
  const entries = value.split(',').map((o) => o.trim());
  if (entries.some((o) => o === '')) {
    throw new InvalidConfigError('CORS_ALLOWED_ORIGINS', 'contains an empty entry (check for a stray or doubled comma)');
  }
  if (entries.includes('*')) {
    if (entries.length > 1) throw new InvalidConfigError('CORS_ALLOWED_ORIGINS', '"*" cannot be combined with other origins');
    return 'any';
  }
  for (const entry of entries) {
    if (entry.includes('*')) {
      throw new InvalidConfigError('CORS_ALLOWED_ORIGINS', `"${entry}": subdomain wildcards are not supported; list each origin exactly, or use a lone "*"`);
    }
  }
  for (const entry of entries) {
    let origin: string | null = null;
    try {
      const url = new URL(entry);
      if (url.protocol === 'http:' || url.protocol === 'https:') origin = url.origin;
    } catch {
      // falls through to the error below
    }
    if (origin !== entry) {
      throw new InvalidConfigError(
        'CORS_ALLOWED_ORIGINS',
        `"${entry}" must be an exact http(s) origin such as "https://app.example.com" (no path, trailing slash or credentials)`,
      );
    }
  }
  return [...new Set(entries)];
}

/** Splits a comma-separated role list; blank entries are dropped. */
export function parseRoleList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((r) => r.trim()).filter((r) => r.length > 0);
}


export interface RoleConfig {
  /** Roles that may use the console; null means no restriction. */
  allowed: string[] | null;
  admin: string[];
  apiRead: string[];
}

export function roleConfig(env: Pick<Env, 'ALLOWED_ROLES' | 'ADMIN_ROLES' | 'API_READ_ROLES'>): RoleConfig {
  const allowed = typeof env.ALLOWED_ROLES === 'string' && env.ALLOWED_ROLES.trim() !== '';
  return {
    allowed: allowed ? parseRoleList(env.ALLOWED_ROLES) : null,
    admin: parseRoleList(env.ADMIN_ROLES),
    apiRead: parseRoleList(env.API_READ_ROLES),
  };
}

let warnedUnrestricted = false;

/** Logs once per isolate that nothing restricts who may use the console. */
function warnUnrestricted(env: Env): void {
  if (warnedUnrestricted) return;
  warnedUnrestricted = true;
  const config = roleConfig(env);
  if (config.allowed === null) console.warn('ALLOWED_ROLES is not set: every logged-in user can use the console');
  const overlap = config.apiRead.filter((r) => config.allowed?.includes(r) || config.admin.includes(r));
  if (overlap.length > 0) {
    console.warn(
      `API_READ_ROLES overlaps ALLOWED_ROLES/ADMIN_ROLES (${overlap.join(', ')}): every member holding such a role is a service caller and reads every job through the external API`,
    );
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Parses PART_FINDER_URL: unset/empty means the lookup is disabled (null). Otherwise it must be an
 * absolute https URL (plain http only for loopback, i.e. local development) without query or
 * fragment, so the API key never travels in clear text. The trailing slash is dropped.
 * `viaVpc` (a VPC service binding carries the request over a private tunnel) also allows plain http.
 */
export function parsePartFinderUrl(value: string | undefined, viaVpc = false): string | null {
  return parseServiceUrl('PART_FINDER_URL', value, viaVpc);
}

export interface PartbookConfig {
  baseUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
}

export const DEFAULT_PARTBOOK_TIMEOUT_MS = 5_000;

/** Parses PARTBOOK_TIMEOUT ("500ms", "5s", "1m") into milliseconds; unset/empty means 5s. */
function parsePartbookTimeout(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_PARTBOOK_TIMEOUT_MS;
  const match = /^(\d+)(ms|s|m)$/.exec(value.trim());
  const ms = match ? Number(match[1]) * { ms: 1, s: 1_000, m: 60_000 }[match[2] as 'ms' | 's' | 'm'] : 0;
  if (ms < 1 || ms > 600_000) throw new InvalidConfigError('PARTBOOK_TIMEOUT', `must look like "5s" or "500ms" and be at most 10m, got "${value}"`);
  return ms;
}

/**
 * The partbook import's settings, or null when it is off: no PARTBOOK_BASE_URL (same rules as
 * PART_FINDER_URL), or no service account yet. The secret is set separately from the vars, so a
 * missing one only turns the import off instead of failing every route.
 */
export function partbookConfig(
  env: Pick<Env, 'PARTBOOK_BASE_URL' | 'PARTBOOK_TIMEOUT' | 'PARTBOOK' | 'OIDC_ISSUER' | 'OIDC_SERVICE_CLIENT_ID' | 'OIDC_SERVICE_CLIENT_SECRET'>,
): PartbookConfig | null {
  const baseUrl = parseServiceUrl('PARTBOOK_BASE_URL', env.PARTBOOK_BASE_URL, !!env.PARTBOOK);
  const timeoutMs = parsePartbookTimeout(env.PARTBOOK_TIMEOUT);
  if (!baseUrl || !env.OIDC_SERVICE_CLIENT_ID || !env.OIDC_SERVICE_CLIENT_SECRET) return null;
  return {
    baseUrl,
    issuer: env.OIDC_ISSUER,
    clientId: env.OIDC_SERVICE_CLIENT_ID,
    clientSecret: env.OIDC_SERVICE_CLIENT_SECRET,
    timeoutMs,
  };
}

function parseServiceUrl(key: string, value: string | undefined, viaVpc: boolean): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidConfigError(key, 'must be an absolute URL');
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && (viaVpc || LOOPBACK_HOSTS.has(url.hostname)));
  if (!secure) throw new InvalidConfigError(key, 'must use https');
  if (url.search || url.hash || url.username || url.password) {
    throw new InvalidConfigError(key, 'must not contain credentials, a query or a fragment');
  }
  return url.toString().replace(/\/+$/, '');
}

/** Throws MissingConfigError if a required var/secret is absent; callers turn this into a 500. */
export function assertEnv(env: Env): void {
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new MissingConfigError(key);
    }
  }
  if (roleConfig(env).admin.length === 0) throw new MissingConfigError('ADMIN_ROLES', 'must list at least one role');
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
  parseCorsOrigins(env.CORS_ALLOWED_ORIGINS);
  parsePartFinderUrl(env.PART_FINDER_URL, !!env.PART_FINDER);
  partbookConfig(env);
  warnUnrestricted(env);
}
