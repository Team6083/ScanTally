/**
 * Bearer-token auth for the external API (spec.md "External systems"). `ApiAuthenticator` is
 * deliberately an interface so a hashed API-key authenticator can be added later (see spec.md
 * "Future extensions") without touching route handlers.
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { forbidden, unauthorized } from '../worker/errors';
import { rolesClaimPath, type Env } from '../shared/env';
import { getClaimRoles, hasRole } from './roles';
import { getDiscovery } from './discovery';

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

type OidcBearerEnv = Pick<Env, 'OIDC_ISSUER' | 'API_AUDIENCE' | 'ROLE_API_READ' | 'OIDC_ROLES_CLAIM' | 'OIDC_CLIENT_ID'>;

export class OidcBearerAuthenticator implements ApiAuthenticator {
  constructor(private readonly env: OidcBearerEnv) {}

  async authenticate(request: Request): Promise<AuthenticatedApiCaller> {
    const header = request.headers.get('Authorization');
    if (!header?.startsWith('Bearer ')) throw unauthorized('Missing bearer token');
    const token = header.slice('Bearer '.length);

    const discovery = await getDiscovery(this.env.OIDC_ISSUER);
    const jwks = jwksFor(discovery.jwks_uri);

    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        issuer: this.env.OIDC_ISSUER,
        audience: this.env.API_AUDIENCE,
        clockTolerance: 60,
      }));
    } catch {
      throw unauthorized('Invalid or expired token');
    }

    const roles = getClaimRoles(payload, rolesClaimPath(this.env));
    if (!hasRole(roles, this.env.ROLE_API_READ)) throw forbidden('Missing required API role');
    if (typeof payload.sub !== 'string') throw unauthorized('Token has no subject');

    return { sub: payload.sub, roles };
  }
}
