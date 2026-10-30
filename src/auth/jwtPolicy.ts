/** Shared JWT verification policy: only asymmetric signature algorithms are ever accepted. */

import { decodeProtectedHeader, errors as joseErrors } from 'jose';
import { parseJwtAlgs, type Env } from '../shared/env';

/** Allow-list from OIDC_JWT_ALGS (default RS256). Invalid values throw, see parseJwtAlgs. */
export function allowedJwtAlgs(env: Partial<Pick<Env, 'OIDC_JWT_ALGS'>>): string[] {
  return parseJwtAlgs(env.OIDC_JWT_ALGS);
}

/**
 * Rejects a token whose header `alg` is not on the allow-list before any key lookup. jwtVerify's
 * `algorithms` option enforces the same rule; this explicit check fails fast and keeps `none`/HS*
 * tokens from ever reaching the verifier. An undecodable token is a JWTInvalid (a rejection), not
 * a generic error that callers could mistake for an infrastructure failure.
 */
export function assertAllowedAlg(token: unknown, algs: string[]): void {
  let alg: unknown;
  try {
    ({ alg } = decodeProtectedHeader(token as string));
  } catch {
    throw new joseErrors.JWTInvalid('Malformed token');
  }
  if (typeof alg !== 'string' || !algs.includes(alg)) {
    throw new joseErrors.JOSEAlgNotAllowed('"alg" (Algorithm) Header Parameter value not allowed');
  }
}
