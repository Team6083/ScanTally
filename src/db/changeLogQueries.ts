import type { Selectable } from 'kysely';
import type { Db } from './client';
import type { ChangeLogTable } from './schema';

export async function listChangesAfter(db: Db, afterSeq: number, limit: number): Promise<Selectable<ChangeLogTable>[]> {
  return db.selectFrom('change_log').selectAll().where('seq', '>', afterSeq).orderBy('seq', 'asc').limit(limit).execute();
}

export async function listJobChangesAfter(db: Db, jobId: string, afterSeq: number, limit: number): Promise<Selectable<ChangeLogTable>[]> {
  return db
    .selectFrom('change_log')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('seq', '>', afterSeq)
    .orderBy('seq', 'asc')
    .limit(limit)
    .execute();
}
