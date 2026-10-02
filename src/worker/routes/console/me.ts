import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { unauthorized } from '../../errors';

export const meRoutes = new Hono<AppBindings>().get('/', (c) => {
  const session = c.get('session');
  if (!session) throw unauthorized('Not logged in');
  return c.json({ sub: session.sub, name: session.name, roles: session.roles, csrfToken: session.csrfToken });
});
