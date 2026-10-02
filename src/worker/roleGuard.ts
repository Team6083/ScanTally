import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import { forbidden, unauthorized } from './errors';

/** Admin implies member (spec.md "Console users"). */
export function requireRole(role: 'member' | 'admin'): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const session = c.get('session');
    if (!session) throw unauthorized('Not logged in');
    const allowed =
      role === 'member'
        ? session.roles.includes(c.env.ROLE_MEMBER) || session.roles.includes(c.env.ROLE_ADMIN)
        : session.roles.includes(c.env.ROLE_ADMIN);
    if (!allowed) throw forbidden(`Requires the ${role} role`);
    await next();
  };
}
