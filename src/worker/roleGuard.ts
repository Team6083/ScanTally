import type { Context, MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import { reauthenticate } from './consoleAuth';
import { forbidden, unauthorized } from './errors';

export type Role = 'member' | 'admin';

/** Admin implies member. */
export function sessionHasRole(c: Context<AppBindings>, role: Role): boolean {
  const session = c.get('session');
  if (!session) return false;
  return role === 'member'
    ? session.roles.includes(c.env.ROLE_MEMBER) || session.roles.includes(c.env.ROLE_ADMIN)
    : session.roles.includes(c.env.ROLE_ADMIN);
}

function assertRole(c: Context<AppBindings>, role: Role): void {
  if (!c.get('session')) throw unauthorized('Not logged in');
  if (!sessionHasRole(c, role)) throw forbidden(`Requires the ${role} role`);
}

export function requireRole(role: Role): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    assertRole(c, role);
    await next();
  };
}

/**
 * For high-risk operations: checks the role, re-verifies the session with the IdP (forced
 * refresh), then checks the role again against what the IdP just reported, so a role removed a
 * moment ago cannot be used here. `skip` lets read-only previews (CSV dryRun) bypass the refresh.
 */
export function requireRoleFresh(
  role: Role,
  options: { skip?: (c: Context<AppBindings>) => boolean } = {},
): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    assertRole(c, role);
    if (!options.skip?.(c)) {
      await reauthenticate(c);
      assertRole(c, role);
    }
    await next();
  };
}

/** Same re-verification for handlers that only know mid-request that the operation is high-risk. */
export async function reauthenticateAndRecheck(c: Context<AppBindings>, role: Role): Promise<void> {
  await reauthenticate(c);
  assertRole(c, role);
}
