import type { Db } from './client';
import type { ChangeEntityType, ChangeKind } from './schema';

export interface ChangeLogEntry {
  entityType: ChangeEntityType;
  entityId: string;
  change: ChangeKind;
  actor: string;
  at: string;
}

export function changeLogInsert(db: Db, entry: ChangeLogEntry) {
  return db
    .insertInto('change_log')
    .values({
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      change: entry.change,
      actor: entry.actor,
      at: entry.at,
    })
    .compile();
}
