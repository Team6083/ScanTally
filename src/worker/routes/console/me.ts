import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { unauthorized } from '../../errors';

export const meRoutes = new Hono<AppBindings>().get('/', (c) => {
  const session = c.get('session');
  if (!session) throw unauthorized('Not logged in');
  // Role *names* are deployment-configurable (ROLE_MEMBER/ROLE_ADMIN), so the client can't infer
  // these from session.roles itself; compute them here the same way roleGuard.ts does.
  const isAdmin = session.roles.includes(c.env.ROLE_ADMIN);
  const isMember = isAdmin || session.roles.includes(c.env.ROLE_MEMBER);
  return c.json({
    sub: session.sub,
    name: session.name,
    photoUrl: session.photoUrl,
    roles: session.roles,
    isMember,
    isAdmin,
    csrfToken: session.csrfToken,
  });
});
