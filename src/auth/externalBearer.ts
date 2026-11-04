/**
 * Bearer-token auth for the external API. `ApiAuthenticator` is deliberately an interface so a hashed
 * API-key authenticator can be added later without touching route handlers.
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { forbidden, unauthorized } from '../worker/errors';
import { oidcAudience, parseClockSkewSeconds, rolesClaimPath, roleConfig, type Env } from '../shared/env';
import { extractRoles, hasAnyRole } from './roles';
import { getDiscovery } from './discovery';
import { allowedJwtAlgs, assertAllowedAlg } from './jwtPolicy';

export interface AuthenticatedApiCaller {
  sub: string;
  roles: string[];
}

export interface ApiAuthenticator {
  authenticate(request: Request): Promise<AuthenticatedApiCaller>;
}

const JWKS_CACHE_MS = 60 * 60 * 1000;
const jwksByUrl = new Map<string, JWTVerifyGetKey>();

function jwksFor(url: string): JWTVerifyGetKey {
  let jwks = jwksByUrl.get(url);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(url), { cacheMaxAge: JWKS_CACHE_MS });
    jwksByUrl.set(url, jwks);
  }
  return jwks;
}

type OidcBearerEnv = Pick<
  Env,
  | 'OIDC_ISSUER' | 'OIDC_AUDIENCE' | 'API_AUDIENCE' | 'API_READ_ROLES' | 'ROLE_API_READ' | 'ALLOWED_ROLES' | 'ADMIN_ROLES' | 'ROLE_MEMBER' | 'ROLE_ADMIN'
  | 'OIDC_ROLES_CLAIM' | 'OIDC_CLIENT_ID' | 'OIDC_JWT_ALGS' | 'OIDC_CLOCK_SKEW'
>;

export class OidcBearerAuthenticator implements ApiAuthenticator {
  constructor(private readonly env: OidcBearerEnv) {}

  async authenticate(request: Request): Promise<AuthenticatedApiCaller> {
    const header = request.headers.get('Authorization');
    if (!header?.startsWith('Bearer ')) throw unauthorized('Missing bearer token');
    const token = header.slice('Bearer '.length);

    const discovery = await getDiscovery(this.env.OIDC_ISSUER);
    const jwks = jwksFor(discovery.jwks_uri);

    const algorithms = allowedJwtAlgs(this.env);
    let payload;
    try {
      assertAllowedAlg(token, algorithms);
      ({ payload } = await jwtVerify(token, jwks, {
        issuer: this.env.OIDC_ISSUER,
        audience: oidcAudience(this.env),
        algorithms,
        requiredClaims: ['exp', 'sub'],
        clockTolerance: parseClockSkewSeconds(this.env.OIDC_CLOCK_SKEW),
      }));
    } catch {
      throw unauthorized('Invalid or expired token');
    }

    // Keycloak marks access tokens typ "Bearer" (ID and refresh tokens are "ID"/"Refresh"); require it.
    if (payload.typ !== 'Bearer') {
      throw unauthorized('Not an access token');
    }
    if (typeof payload.sub !== 'string') throw unauthorized('Token has no subject');

    const roles = extractRoles(payload, rolesClaimPath(this.env));
    if (!hasAnyRole(roles, roleConfig(this.env).apiRead)) throw forbidden('Missing required API role');

    return { sub: payload.sub, roles };
  }
}
