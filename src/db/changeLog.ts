import { sql, type RawBuilder } from 'kysely';
import type { Db } from './client';
import type { ChangeEntityType, ChangeKind } from './schema';

export interface ChangeLogEntry {
  entityType: ChangeEntityType;
  entityId: string;
  /** Job the change belongs to; defaults to the entity itself for job changes. */
  jobId?: string | null;
  change: ChangeKind;
  actor: string;
  /** Required by the API for admin corrections of closed jobs. */
  reason?: string | null;
  at: string;
}

export function changeLogInsert(db: Db, entry: ChangeLogEntry) {
  return db
    .insertInto('change_log')
    .values({
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      job_id: entry.jobId ?? (entry.entityType === 'job' ? entry.entityId : null),
      change: entry.change,
      actor: entry.actor,
      reason: entry.reason ?? null,
      at: entry.at,
    })
    .compile();
}

/**
 * Like changeLogInsert, but writes the row only while `guard` holds. Used in batches whose first
 * statement may legitimately turn into a no-op, so the log never records a change that didn't happen.
 */
export function changeLogInsertWhere(db: Db, entry: ChangeLogEntry, guard: RawBuilder<unknown>) {
  const jobId = entry.jobId ?? (entry.entityType === 'job' ? entry.entityId : null);
  return sql`insert into change_log (entity_type, entity_id, job_id, change, actor, reason, at)
    select ${entry.entityType}, ${entry.entityId}, ${jobId}, ${entry.change}, ${entry.actor}, ${entry.reason ?? null}, ${entry.at}
    where ${guard}`.compile(db);
}
