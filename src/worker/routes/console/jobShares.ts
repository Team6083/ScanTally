import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, notFound, readJson } from '../../errors';
import { requireRole } from '../../roleGuard';
import { requireJobAccess } from '../../jobAccess';
import { getUser, getUsersBySubs } from '../../../db/users';
import { listShares, removeShare, setGeneralAccess, transferOwnership, upsertShare } from '../../../db/jobShares';
import { generalAccessBody, shareLevelBody, transferOwnerBody } from '../../../shared/schemas/console';

/**
 * Sharing management, mounted under /api/console/jobs/:id. Owner or admin only. Nothing here
 * touches jobs.updated_at or the change log, which feed the external API.
 */
export const jobSharesRoutes = new Hono<AppBindings>()
  .get('/shares', requireRole('member'), async (c) => {
    const { job } = await requireJobAccess(c, c.req.param('id'), 'owner');
    const db = c.get('db');
    const shares = await listShares(db, job.id);
    const users = await getUsersBySubs(db, shares.map((s) => s.user_sub));
    return c.json({
      generalAccess: job.general_access,
      shares: shares.map((s) => {
        const user = users.get(s.user_sub);
        return {
          sub: s.user_sub,
          name: user?.name ?? s.user_sub,
          photoUrl: user?.photo_url ?? null,
          level: s.level,
          createdAt: s.created_at,
        };
      }),
    });
  })
  .put('/shares/:sub', requireRole('member'), async (c) => {
    const { job } = await requireJobAccess(c, c.req.param('id'), 'owner');
    const session = c.get('session');
    if (!session) throw forbidden();
    const sub = c.req.param('sub');
    const body = shareLevelBody.parse(await readJson(c));
    if (sub === job.owner_sub) throw badRequest('share_with_owner', 'The owner already has full access');
    const db = c.get('db');
    if (!(await getUser(db, sub))) throw notFound('User not found');
    await upsertShare(db, { jobId: job.id, sub, level: body.level, actor: session.sub, now: new Date().toISOString() });
    return c.json({ ok: true });
  })
  .delete('/shares/:sub', requireRole('member'), async (c) => {
    const { job } = await requireJobAccess(c, c.req.param('id'), 'owner');
    if (!(await removeShare(c.get('db'), job.id, c.req.param('sub')))) throw notFound('Share not found');
    return c.json({ ok: true });
  })
  .put('/general-access', requireRole('member'), async (c) => {
    const { job } = await requireJobAccess(c, c.req.param('id'), 'owner');
    const body = generalAccessBody.parse(await readJson(c));
    await setGeneralAccess(c.get('db'), job.id, body.level);
    return c.json({ ok: true });
  })
  .post('/transfer', requireRole('member'), async (c) => {
    const { job } = await requireJobAccess(c, c.req.param('id'), 'owner');
    const session = c.get('session');
    if (!session) throw forbidden();
    const body = transferOwnerBody.parse(await readJson(c));
    if (body.sub === job.owner_sub) throw badRequest('already_owner', 'This user already owns the job');
    const db = c.get('db');
    if (!(await getUser(db, body.sub))) throw notFound('User not found');
    await transferOwnership(c.env.DB, db, {
      jobId: job.id,
      oldOwnerSub: job.owner_sub,
      newOwnerSub: body.sub,
      actor: session.sub,
      now: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });
