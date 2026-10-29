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
  SESSION_SECRET: string;
  TOKEN_ENC_KEY: string;
}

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
  'SESSION_SECRET',
  'TOKEN_ENC_KEY',
];

export class MissingConfigError extends Error {
  constructor(public readonly key: string) {
    super(`Missing required configuration: ${key}`);
  }
}

/** Throws MissingConfigError if a required var/secret is absent; callers turn this into a 500. */
export function assertEnv(env: Env): void {
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new MissingConfigError(key);
    }
  }
}

/** Substitutes "{client_id}" in a configured claim path, e.g. "resource_access.{client_id}.roles". */
export function rolesClaimPath(env: Pick<Env, 'OIDC_ROLES_CLAIM' | 'OIDC_CLIENT_ID'>): string {
  return env.OIDC_ROLES_CLAIM.replaceAll('{client_id}', env.OIDC_CLIENT_ID);
}
