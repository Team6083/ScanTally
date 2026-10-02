import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import { freezeLinesQueries } from './jobResultLines';
import type { ResolvedSummaryLine } from './summary';

/** Close + freeze: status change and job_result_lines land in the same D1 batch. */
export async function closeAndFreeze(
  d1: D1Database,
  db: Db,
  jobId: string,
  lines: ResolvedSummaryLine[],
  actor: string,
  now: string,
): Promise<void> {
  await runBatch(d1, [
    ...freezeLinesQueries(db, jobId, lines, now),
    db.updateTable('jobs').set({ status: 'closed', closed_at: now, closed_by_sub: actor, updated_at: now }).where('id', '=', jobId).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: jobId, change: 'status_changed', actor, at: now }),
  ]);
}

/** Admin re-freeze: recompute job_result_lines from current mappings, same D1 batch. */
export async function refreeze(
  d1: D1Database,
  db: Db,
  jobId: string,
  lines: ResolvedSummaryLine[],
  actor: string,
  now: string,
): Promise<void> {
  await runBatch(d1, [
    ...freezeLinesQueries(db, jobId, lines, now),
    db.updateTable('jobs').set({ updated_at: now }).where('id', '=', jobId).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: jobId, change: 'refrozen', actor, at: now }),
  ]);
}
