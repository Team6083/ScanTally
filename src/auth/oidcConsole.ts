/**
 * Console login: Authorization Code + PKCE against the configured OIDC issuer.
 */

import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { unauthorized } from '../worker/errors';
import { parseClockSkewSeconds, rolesClaimPath, type Env } from '../shared/env';
import { extractRoles } from './roles';
import { getDiscovery, type OidcDiscovery } from './discovery';
import { bytesToBase64Url } from './base64';
import { allowedJwtAlgs, assertAllowedAlg } from './jwtPolicy';

export interface PkcePair {
  verifier: string;
  challenge: string;
}

export async function generatePkce(): Promise<PkcePair> {
  const verifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: bytesToBase64Url(new Uint8Array(digest)) };
}

export function randomState(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Constant-time string equality (length is not secret here, content is). */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function randomNonce(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export function buildAuthorizationUrl(params: {
  discovery: OidcDiscovery;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const url = new URL(params.discovery.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', 'openid profile email');
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', params.nonce);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function buildEndSessionUrl(
  discovery: OidcDiscovery,
  clientId: string,
  postLogoutRedirectUri: string,
): string | null {
  if (!discovery.end_session_endpoint) return null;
  const url = new URL(discovery.end_session_endpoint);
  // We keep no ID token, so identify the client instead of sending id_token_hint (OIDC RP-Initiated
  // Logout allows this; Keycloak requires one of the two when post_logout_redirect_uri is present).
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
  return url.toString();
}

interface TokenResponse {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  token_type: string;
  expires_in?: number;
  refresh_expires_in?: number;
}

async function exchangeCode(params: {
  discovery: OidcDiscovery;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code_verifier: params.codeVerifier,
  });
  const res = await fetch(params.discovery.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw unauthorized('OIDC token exchange failed');
  return (await res.json()) as TokenResponse;
}

const jwksByUrl = new Map<string, JWTVerifyGetKey>();
function jwksFor(url: string): JWTVerifyGetKey {
  let jwks = jwksByUrl.get(url);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(url), { cacheMaxAge: 60 * 60 * 1000 });
    jwksByUrl.set(url, jwks);
  }
  return jwks;
}

export interface ConsoleIdentity {
  sub: string;
  name: string;
  photoUrl?: string;
  roles: string[];
}

/** IdP tokens as the session store keeps them (plaintext; encrypted before they reach D1). */
export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  /** ISO timestamp when the access token expires. */
  accessExpiresAt: string;
  /** ISO timestamp when the refresh token expires, or null when the IdP did not say. */
  refreshExpiresAt: string | null;
}

type ConsoleOidcEnv = Pick<
  Env,
  'OIDC_ISSUER' | 'OIDC_CLIENT_ID' | 'OIDC_CLIENT_SECRET' | 'OIDC_ROLES_CLAIM' | 'OIDC_JWT_ALGS' | 'OIDC_CLOCK_SKEW'
>;

type VerifyEnv = Pick<ConsoleOidcEnv, 'OIDC_ISSUER' | 'OIDC_CLIENT_ID' | 'OIDC_JWT_ALGS' | 'OIDC_CLOCK_SKEW'>;

/**
 * Fully validates the ID token (signature, iss, aud contains our client id, azp, exp, nonce when
 * given) and the access token (signature, iss, exp, azp is our client, same sub as the ID token).
 * Throws on any failure. A response without an ID token is only accepted when `requireIdToken` is
 * false (refresh responses may omit it).
 */
export async function verifyTokenResponse(
  env: VerifyEnv,
  jwks: JWTVerifyGetKey,
  tokens: Pick<TokenResponse, 'access_token' | 'id_token'>,
  options: { requireIdToken: boolean; expectedNonce: string | null },
): Promise<{ accessPayload: JWTPayload; idPayload: JWTPayload | null }> {
  const algorithms = allowedJwtAlgs(env);
  const common = {
    issuer: env.OIDC_ISSUER,
    algorithms,
    clockTolerance: parseClockSkewSeconds(env.OIDC_CLOCK_SKEW),
  };

  let idPayload: JWTPayload | null = null;
  if (tokens.id_token) {
    assertAllowedAlg(tokens.id_token, algorithms);
    const verified = await jwtVerify(tokens.id_token, jwks, {
      ...common,
      audience: env.OIDC_CLIENT_ID,
      requiredClaims: ['exp', 'sub'],
    });
    idPayload = verified.payload;
    const multipleAud = Array.isArray(idPayload.aud) && idPayload.aud.length > 1;
    if ((multipleAud || idPayload.azp !== undefined) && idPayload.azp !== env.OIDC_CLIENT_ID) {
      throw new joseErrors.JWTClaimValidationFailed('unexpected "azp" claim value', idPayload, 'azp', 'check_failed');
    }
    // expectedNonce is null only for refresh responses; at login an empty expectation never passes.
    if (
      options.expectedNonce !== null &&
      (!options.expectedNonce || typeof idPayload.nonce !== 'string' || !safeEqual(idPayload.nonce, options.expectedNonce))
    ) {
      throw new joseErrors.JWTClaimValidationFailed('unexpected "nonce" claim value', idPayload, 'nonce', 'check_failed');
    }
  } else if (options.requireIdToken) {
    throw new joseErrors.JWTInvalid('IdP response has no ID token');
  }

  assertAllowedAlg(tokens.access_token, algorithms);
  const { payload: accessPayload } = await jwtVerify(tokens.access_token, jwks, {
    ...common,
    requiredClaims: ['exp', 'sub'],
  });
  if (accessPayload.azp !== env.OIDC_CLIENT_ID) {
    throw new joseErrors.JWTClaimValidationFailed('unexpected "azp" claim value', accessPayload, 'azp', 'check_failed');
  }
  if (idPayload && idPayload.sub !== accessPayload.sub) {
    throw new joseErrors.JWTClaimValidationFailed('access token "sub" differs from ID token', accessPayload, 'sub', 'check_failed');
  }
  return { accessPayload, idPayload };
}

/** Verifies a token response from the IdP and extracts identity, roles and expiry times. */
async function readTokenResponse(
  env: ConsoleOidcEnv,
  discovery: OidcDiscovery,
  tokens: TokenResponse,
  fallbackRefreshToken: string | null,
  login: { expectedNonce: string } | null,
): Promise<{ identity: ConsoleIdentity; tokens: SessionTokens; nameFromIdToken: string | null }> {
  const { accessPayload, idPayload } = await verifyTokenResponse(env, jwksFor(discovery.jwks_uri), tokens, {
    requireIdToken: login !== null,
    expectedNonce: login ? login.expectedNonce : null,
  });

  let name: string | undefined, photoUrl: string | undefined;
  if (idPayload) {
    name = String(idPayload.name || idPayload.preferred_username || '') || undefined;
    photoUrl = String(idPayload.picture || idPayload.avatar_url || '') || undefined;
  }

  if (typeof accessPayload.sub !== 'string') throw new joseErrors.JWTInvalid('Token has no subject');

  const now = Date.now();
  const accessLifetimeMs =
    typeof tokens.expires_in === 'number'
      ? tokens.expires_in * 1000
      : typeof accessPayload.exp === 'number'
        ? accessPayload.exp * 1000 - now
        : 0;
  // Keycloak reports 0 for refresh tokens that never expire.
  const refreshExpiresAt =
    typeof tokens.refresh_expires_in === 'number' && tokens.refresh_expires_in > 0
      ? new Date(now + tokens.refresh_expires_in * 1000).toISOString()
      : null;

  const refreshToken = tokens.refresh_token ?? fallbackRefreshToken;
  if (!refreshToken) throw new MissingRefreshTokenError();

  return {
    // Refreshes may omit the ID token, in which case callers keep the name they already have.
    nameFromIdToken: name || null,
    identity: {
      sub: accessPayload.sub,
      name: name || accessPayload.sub,
      photoUrl: photoUrl,
      roles: extractRoles(accessPayload, rolesClaimPath(env)),
    },
    tokens: {
      accessToken: tokens.access_token,
      refreshToken,
      accessExpiresAt: new Date(now + accessLifetimeMs).toISOString(),
      refreshExpiresAt,
    },
  };
}

/** The IdP did not issue a refresh token, so the session could never outlive its access token. */
export class MissingRefreshTokenError extends Error {
  constructor() {
    super('The IdP did not return a refresh token; enable refresh tokens for the console client');
  }
}

/** Completes the Authorization Code + PKCE exchange and returns the user identity and IdP tokens. */
export async function completeLogin(
  env: ConsoleOidcEnv,
  params: { code: string; redirectUri: string; codeVerifier: string; nonce: string },
): Promise<{ identity: ConsoleIdentity; tokens: SessionTokens }> {
  // A login state without a nonce (e.g. minted before nonces existed) must never complete.
  if (!params.nonce) throw unauthorized('Login state has no nonce');
  const discovery = await getDiscovery(env.OIDC_ISSUER);
  const response = await exchangeCode({
    discovery,
    clientId: env.OIDC_CLIENT_ID,
    clientSecret: env.OIDC_CLIENT_SECRET,
    code: params.code,
    redirectUri: params.redirectUri,
    codeVerifier: params.codeVerifier,
  });

  try {
    const { identity, tokens } = await readTokenResponse(env, discovery, response, null, { expectedNonce: params.nonce });
    return { identity, tokens };
  } catch (err) {
    if (err instanceof MissingRefreshTokenError) throw err;
    throw unauthorized('Invalid tokens from IdP');
  }
}

export type RefreshResult =
  | { ok: true; identity: ConsoleIdentity; nameFromIdToken: string | null; tokens: SessionTokens }
  /** The IdP refused the refresh token (revoked, expired, session ended): the user must log in again. */
  | { ok: false; reason: 'rejected' }
  /** Network error or 5xx: the IdP could not answer, so the session must be left alone. */
  | { ok: false; reason: 'unavailable' };

/** JWT/JWS verification failures mean the IdP answered but with a bad token; anything else is infrastructure. */
function isTokenRejection(err: unknown): boolean {
  return (
    err instanceof joseErrors.JWTInvalid ||
    err instanceof joseErrors.JOSEAlgNotAllowed ||
    err instanceof joseErrors.JWSInvalid ||
    err instanceof joseErrors.JWTClaimValidationFailed ||
    err instanceof joseErrors.JWTExpired ||
    err instanceof joseErrors.JWSSignatureVerificationFailed ||
    // The IdP answered 200 with a body that is not JSON.
    err instanceof SyntaxError ||
    err instanceof MissingRefreshTokenError
  );
}

/** Exchanges the refresh token for new tokens (and re-reads roles from the new access token). */
export async function refreshTokens(env: ConsoleOidcEnv, refreshToken: string): Promise<RefreshResult> {
  let response: Response;
  let discovery: OidcDiscovery;
  try {
    discovery = await getDiscovery(env.OIDC_ISSUER);
    response = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: env.OIDC_CLIENT_ID,
        client_secret: env.OIDC_CLIENT_SECRET,
      }),
      // Shorter than the refresh lease in consoleAuth.ts, so a hung IdP cannot outlive its lock.
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, reason: 'unavailable' };
  }

  if (response.status >= 500 || response.status === 429 || response.status === 408) {
    return { ok: false, reason: 'unavailable' };
  }
  if (!response.ok) return { ok: false, reason: 'rejected' };

  try {
    const result = await readTokenResponse(env, discovery, (await response.json()) as TokenResponse, refreshToken, null);
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, reason: isTokenRejection(err) ? 'rejected' : 'unavailable' };
  }
}

/** Best-effort revocation (RFC 7009) of a refresh token at logout; a no-op when the IdP has no endpoint. */
export async function revokeRefreshToken(env: ConsoleOidcEnv, refreshToken: string): Promise<void> {
  try {
    const discovery = await getDiscovery(env.OIDC_ISSUER);
    if (!discovery.revocation_endpoint) return;
    await fetch(discovery.revocation_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: refreshToken,
        token_type_hint: 'refresh_token',
        client_id: env.OIDC_CLIENT_ID,
        client_secret: env.OIDC_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Logout must still succeed locally if the IdP is unreachable.
  }
}

export { getDiscovery };
