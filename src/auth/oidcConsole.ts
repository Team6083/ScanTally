/**
 * Console login: Authorization Code + PKCE against the configured OIDC issuer. See spec.md
 * "Console users (generic OIDC; Keycloak is the reference IdP)".
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { unauthorized } from '../worker/errors';
import { rolesClaimPath, type Env } from '../shared/env';
import { getClaimRoles } from './roles';
import { getDiscovery, type OidcDiscovery } from './discovery';
import { bytesToBase64Url } from './base64';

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

export function buildAuthorizationUrl(params: {
  discovery: OidcDiscovery;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(params.discovery.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', 'openid profile');
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function buildEndSessionUrl(discovery: OidcDiscovery, postLogoutRedirectUri: string): string | null {
  if (!discovery.end_session_endpoint) return null;
  const url = new URL(discovery.end_session_endpoint);
  url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
  return url.toString();
}

interface TokenResponse {
  access_token: string;
  id_token?: string;
  token_type: string;
  expires_in?: number;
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
  roles: string[];
}

type ConsoleOidcEnv = Pick<
  Env,
  'OIDC_ISSUER' | 'OIDC_CLIENT_ID' | 'OIDC_CLIENT_SECRET' | 'OIDC_ROLES_CLAIM'
>;

/** Completes the Authorization Code + PKCE exchange and returns the resolved user identity. */
export async function completeLogin(
  env: ConsoleOidcEnv,
  params: { code: string; redirectUri: string; codeVerifier: string },
): Promise<ConsoleIdentity> {
  const discovery = await getDiscovery(env.OIDC_ISSUER);
  const tokens = await exchangeCode({
    discovery,
    clientId: env.OIDC_CLIENT_ID,
    clientSecret: env.OIDC_CLIENT_SECRET,
    code: params.code,
    redirectUri: params.redirectUri,
    codeVerifier: params.codeVerifier,
  });

  const jwks = jwksFor(discovery.jwks_uri);
  const { payload: accessPayload } = await jwtVerify(tokens.access_token, jwks, {
    issuer: env.OIDC_ISSUER,
    clockTolerance: 60,
  }).catch(() => {
    throw unauthorized('Invalid access token from IdP');
  });

  let name = '';
  if (tokens.id_token) {
    const { payload: idPayload } = await jwtVerify(tokens.id_token, jwks, {
      issuer: env.OIDC_ISSUER,
      clockTolerance: 60,
    }).catch(() => ({ payload: {} as Record<string, unknown> }));
    name = String(idPayload.name ?? idPayload.preferred_username ?? '');
  }

  if (typeof accessPayload.sub !== 'string') throw unauthorized('Token has no subject');
  const roles = getClaimRoles(accessPayload, rolesClaimPath(env));

  return { sub: accessPayload.sub, name: name || accessPayload.sub, roles };
}

export { getDiscovery };
