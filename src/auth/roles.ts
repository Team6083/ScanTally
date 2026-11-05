import { roleConfig, type Env } from '../shared/env';

function claimStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Every role the access token carries, written the way ALLOWED_ROLES/ADMIN_ROLES/API_READ_ROLES
 * write them: realm roles (realm_access.roles) as "role", client roles
 * (resource_access.<client>.roles) as "client-id:role".
 */
export function extractRoles(payload: Record<string, unknown>): string[] {
  const roles = new Set<string>();
  const realmAccess = payload.realm_access;
  if (typeof realmAccess === 'object' && realmAccess !== null) {
    for (const role of claimStrings((realmAccess as Record<string, unknown>).roles)) roles.add(role);
  }
  const resourceAccess = payload.resource_access;
  if (typeof resourceAccess === 'object' && resourceAccess !== null) {
    for (const [client, access] of Object.entries(resourceAccess)) {
      if (typeof access !== 'object' || access === null) continue;
      for (const role of claimStrings((access as Record<string, unknown>).roles)) roles.add(`${client}:${role}`);
    }
  }
  return [...roles];
}

/** True when the token has at least one of the configured roles. */
export function hasAnyRole(roles: string[], wanted: string[]): boolean {
  return wanted.some((role) => roles.includes(role));
}

type RoleEnv = Pick<Env, 'ALLOWED_ROLES' | 'ADMIN_ROLES' | 'API_READ_ROLES'>;

/** Admin implies member; with no ALLOWED_ROLES every logged-in user is a member. */
export function consoleRoles(roles: string[], env: RoleEnv): { isAdmin: boolean; isMember: boolean } {
  const config = roleConfig(env);
  const isAdmin = hasAnyRole(roles, config.admin);
  return { isAdmin, isMember: isAdmin || config.allowed === null || hasAnyRole(roles, config.allowed) };
}
