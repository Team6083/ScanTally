import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { requireRole } from '../../roleGuard';
import { searchUsers } from '../../../db/users';

export const usersRoutes = new Hono<AppBindings>().get('/', requireRole('member'), async (c) => {
  const users = await searchUsers(c.get('db'), c.req.query('q') ?? '');
  return c.json({ users });
});
