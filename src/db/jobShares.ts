import { sql } from 'kysely';
import type { Db } from './client';
import { runBatch } from './batch';
import type { GeneralAccess, JobSharesTable, ShareLevel } from './schema';

export async function getShareLevel(db: Db, jobId: string, sub: string): Promise<ShareLevel | null> {
  const row = await db
    .selectFrom('job_shares')
    .select('level')
    .where('job_id', '=', jobId)
    .where('user_sub', '=', sub)
    .executeTakeFirst();
  return row?.level ?? null;
}

export async function listShares(db: Db, jobId: string): Promise<JobSharesTable[]> {
  return db.selectFrom('job_shares').selectAll().where('job_id', '=', jobId).orderBy('created_at').orderBy('user_sub').execute();
}

/** Adds the share or changes its level. Does not touch jobs.updated_at or the change log. */
export async function upsertShare(
  db: Db,
  share: { jobId: string; sub: string; level: ShareLevel; actor: string; now: string },
): Promise<void> {
  await db
    .insertInto('job_shares')
    .values({ job_id: share.jobId, user_sub: share.sub, level: share.level, created_at: share.now, created_by_sub: share.actor })
    .onConflict((oc) => oc.columns(['job_id', 'user_sub']).doUpdateSet({ level: share.level }))
    .execute();
}

export async function removeShare(db: Db, jobId: string, sub: string): Promise<boolean> {
  const result = await db.deleteFrom('job_shares').where('job_id', '=', jobId).where('user_sub', '=', sub).executeTakeFirst();
  return Number(result.numDeletedRows ?? 0) > 0;
}

export async function setGeneralAccess(db: Db, jobId: string, level: GeneralAccess): Promise<void> {
  await db.updateTable('jobs').set({ general_access: level }).where('id', '=', jobId).execute();
}

/** One atomic batch: new owner, the old owner becomes an editor, the new owner's own share goes away. */
export async function transferOwnership(
  d1: D1Database,
  db: Db,
  params: { jobId: string; oldOwnerSub: string; newOwnerSub: string; actor: string; now: string },
): Promise<void> {
  await runBatch(d1, [
    db.updateTable('jobs').set({ owner_sub: params.newOwnerSub }).where('id', '=', params.jobId).compile(),
    db
      .insertInto('job_shares')
      .values({
        job_id: params.jobId,
        user_sub: params.oldOwnerSub,
        level: 'editor',
        created_at: params.now,
        created_by_sub: params.actor,
      })
      .onConflict((oc) => oc.columns(['job_id', 'user_sub']).doUpdateSet({ level: 'editor' }))
      .compile(),
    db.deleteFrom('job_shares').where('job_id', '=', params.jobId).where('user_sub', '=', params.newOwnerSub).compile(),
  ]);
}

/** SQL predicate: this job is shared with `sub` directly or through its general access. */
export function sharedWithPredicate(sub: string) {
  return sql<boolean>`(jobs.general_access != 'off' OR EXISTS (SELECT 1 FROM job_shares js WHERE js.job_id = jobs.id AND js.user_sub = ${sub}))`;
}

/** The levels `sub` holds through per-user shares on the given jobs. */
export async function getSharesForUser(db: Db, sub: string, jobIds: string[]): Promise<Map<string, ShareLevel>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('job_shares')
    .select(['job_id', 'level'])
    .where('user_sub', '=', sub)
    .where('job_id', 'in', jobIds)
    .execute();
  return new Map(rows.map((r) => [r.job_id, r.level]));
}
