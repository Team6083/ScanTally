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
