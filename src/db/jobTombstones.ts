import type { Db } from './client';
import type { JobTombstonesTable } from './schema';

export async function listTombstonesSince(db: Db, since?: string): Promise<JobTombstonesTable[]> {
  let query = db.selectFrom('job_tombstones').selectAll();
  if (since) query = query.where('deleted_at', '>=', since);
  return query.orderBy('deleted_at', 'asc').execute();
}
