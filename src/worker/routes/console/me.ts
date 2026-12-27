import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { consoleRoles } from '../../../auth/roles';
import { unauthorized } from '../../errors';
import { parsePartFinderUrl, partbookConfig } from '../../../shared/env';

export const meRoutes = new Hono<AppBindings>().get('/', (c) => {
  const session = c.get('session');
  if (!session) throw unauthorized('Not logged in');
  // Role *names* are deployment-configurable (ALLOWED_ROLES/ADMIN_ROLES), so the client can't infer
  // these from session.roles itself; compute them here the same way roleGuard.ts does.
  const { isAdmin, isMember } = consoleRoles(session.roles, c.env);
  return c.json({
    sub: session.sub,
    name: session.name,
    photoUrl: session.photoUrl,
    roles: session.roles,
    isMember,
    isAdmin,
    csrfToken: session.csrfToken,
    features: {
      partLookup: parsePartFinderUrl(c.env.PART_FINDER_URL, !!c.env.PART_FINDER) !== null,
      partbookImport: partbookConfig(c.env) !== null,
    },
  });
});
