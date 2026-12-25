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

export type ApiCallerKind = 'service' | 'user';

/**
 * Who is calling the external API, decided by the token's roles:
 * - any API_READ_ROLES role: a `service` caller with full read access;
 * - otherwise a member, which here is an admin or (only when ALLOWED_ROLES is configured) a holder of
 *   an ALLOWED_ROLES role: a `user` caller, scoped by job access;
 * - otherwise null (no role: 403).
 * Unlike `consoleRoles`, an unset ALLOWED_ROLES does not make everyone a member: a token that only has
 * the right audience must not start seeing jobs just because the console is open to all.
 */
export function apiCallerKind(
  roles: string[],
  env: RoleEnv,
): { kind: ApiCallerKind; isAdmin: boolean } | null {
  const config = roleConfig(env);
  const isAdmin = hasAnyRole(roles, config.admin);
  if (hasAnyRole(roles, config.apiRead)) return { kind: 'service', isAdmin };
  if (isAdmin || (config.allowed !== null && hasAnyRole(roles, config.allowed))) return { kind: 'user', isAdmin };
  return null;
}
