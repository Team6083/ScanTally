/** Shared JWT verification policy: only asymmetric signature algorithms are ever accepted. */

import { decodeProtectedHeader, errors as joseErrors } from 'jose';
import type { Env } from '../shared/env';

/** Algorithms an operator may allow; anything else (none, HS*) is ignored even if configured. */
const ASYMMETRIC_ALGS = new Set([
  'RS256', 'RS384', 'RS512',
  'PS256', 'PS384', 'PS512',
  'ES256', 'ES384', 'ES512',
  'EdDSA',
]);

export const DEFAULT_JWT_ALGS = ['RS256'];

/** Allow-list from OIDC_JWT_ALGS (comma separated, default RS256), restricted to asymmetric algorithms. */
export function allowedJwtAlgs(env: Partial<Pick<Env, 'OIDC_JWT_ALGS'>>): string[] {
  const configured = (env.OIDC_JWT_ALGS ?? '')
    .split(',')
    .map((alg) => alg.trim())
    .filter((alg) => ASYMMETRIC_ALGS.has(alg));
  return configured.length > 0 ? configured : DEFAULT_JWT_ALGS;
}

/**
 * Rejects a token whose header `alg` is not on the allow-list before any key lookup. jwtVerify's
 * `algorithms` option enforces the same rule; this explicit check fails fast and keeps `none`/HS*
 * tokens from ever reaching the verifier.
 */
export function assertAllowedAlg(token: string, algs: string[]): void {
  const { alg } = decodeProtectedHeader(token);
  if (typeof alg !== 'string' || !algs.includes(alg)) {
    throw new joseErrors.JOSEAlgNotAllowed('"alg" (Algorithm) Header Parameter value not allowed');
  }
}
