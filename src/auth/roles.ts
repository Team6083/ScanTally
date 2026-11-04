import { roleConfig, type Env } from '../shared/env';

/** Reads a dot-path claim (e.g. "resource_access.scantally-console.roles") out of a JWT payload. */
export function getClaimRoles(payload: Record<string, unknown>, path: string): string[] {
  let cur: unknown = payload;
  for (const part of path.split('.')) {
    if (typeof cur !== 'object' || cur === null) return [];
    cur = (cur as Record<string, unknown>)[part];
  }
  return Array.isArray(cur) ? cur.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Every role the access token carries, in the names ALLOWED_ROLES/ADMIN_ROLES/API_READ_ROLES use:
 * realm roles as "role", client roles as "client-id:role". Roles at the configured claim path
 * (OIDC_ROLES_CLAIM, by default this client's roles) are kept under their plain name too, so
 * deployments still on the old ROLE_* variables keep working.
 */
export function extractRoles(payload: Record<string, unknown>, claimPath: string): string[] {
  const roles = new Set<string>(getClaimRoles(payload, claimPath));
  for (const role of getClaimRoles(payload, 'realm_access.roles')) roles.add(role);
  const resourceAccess = payload.resource_access;
  if (typeof resourceAccess === 'object' && resourceAccess !== null) {
    for (const [client, value] of Object.entries(resourceAccess)) {
      for (const role of getClaimRoles({ v: value }, 'v.roles')) roles.add(`${client}:${role}`);
    }
  }
  return [...roles];
}

/** True when the token has at least one of the configured roles. */
export function hasAnyRole(roles: string[], wanted: string[]): boolean {
  return wanted.some((role) => roles.includes(role));
}

type RoleEnv = Pick<Env, 'ALLOWED_ROLES' | 'ADMIN_ROLES' | 'API_READ_ROLES' | 'ROLE_MEMBER' | 'ROLE_ADMIN' | 'ROLE_API_READ'>;

/** Admin implies member; with no ALLOWED_ROLES every logged-in user is a member. */
export function consoleRoles(roles: string[], env: RoleEnv): { isAdmin: boolean; isMember: boolean } {
  const config = roleConfig(env);
  const isAdmin = hasAnyRole(roles, config.admin);
  return { isAdmin, isMember: isAdmin || config.allowed === null || hasAnyRole(roles, config.allowed) };
}
