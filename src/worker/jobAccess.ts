import type { Context } from 'hono';
import type { AppBindings } from './app-context';
import { forbidden, missingRole, notFound, unauthorized } from './errors';
import { reauthenticateAndRecheck, sessionHasRole } from './roleGuard';
import { getJob } from '../db/jobs';
import { getShareLevel } from '../db/jobShares';
import type { JobsTable } from '../db/schema';
import { accessAtLeast, resolveAccess, type AccessLevel, type ShareLevel } from '../domain/jobAccess';

export type RequiredAccess = Exclude<AccessLevel, 'none'>;

export interface JobAccess {
  job: JobsTable;
  access: AccessLevel;
}

/** Access of the session's user to a job, given the share they hold (if already loaded). */
export function accessFor(c: Context<AppBindings>, job: JobsTable, shareLevel: ShareLevel | null): AccessLevel {
  const session = c.get('session');
  if (!session) throw unauthorized('Not logged in');
  return resolveAccess({
    isAdmin: sessionHasRole(c, 'admin'),
    isOwner: job.owner_sub === session.sub,
    generalAccess: job.general_access,
    shareLevel,
  });
}

/**
 * The per-job replacement for a plain member role check. The member role is still required first
 * (so losing it at the IdP removes every access), then the user's level on this job is resolved:
 * no access at all is a 404 so a job's existence is not leaked, too little access is a 403.
 */
export async function requireJobAccess(c: Context<AppBindings>, id: string | undefined, min: RequiredAccess): Promise<JobAccess> {
  const session = c.get('session');
  if (!session) throw unauthorized('Not logged in');
  if (!sessionHasRole(c, 'member')) throw missingRole('Requires the member role');
  const db = c.get('db');
  const job = id ? await getJob(db, id) : undefined;
  if (!job) throw notFound('Job not found');
  const access = accessFor(c, job, await getShareLevel(db, job.id, session.sub));
  if (access === 'none') throw notFound('Job not found');
  if (!accessAtLeast(access, min)) throw forbidden(`Requires ${min} access to this job`);
  return { job, access };
}

/** For high-risk job operations: re-verify with the IdP, then check role and job access again. */
export async function requireJobAccessFresh(c: Context<AppBindings>, id: string | undefined, min: RequiredAccess): Promise<JobAccess> {
  await requireJobAccess(c, id, min);
  await reauthenticateAndRecheck(c, 'member');
  return requireJobAccess(c, id, min);
}
