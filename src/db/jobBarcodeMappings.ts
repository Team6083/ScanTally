import { ulid } from 'ulid';
import type { CompiledQuery } from 'kysely';
import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import type { BarcodeMappingsTable, JobBarcodeMappingsTable } from './schema';
import type { MappingCsvDiffRow } from '../domain/csv';
import { toEan13 } from '../domain/normalization';

export async function listJobMappings(db: Db, jobId: string, search?: string): Promise<JobBarcodeMappingsTable[]> {
  let query = db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', jobId);
  if (search) {
    const needle = `%${search}%`;
    query = query.where((eb) =>
      eb.or([eb('barcode_norm', 'like', needle), eb('sku', 'like', needle), eb('note', 'like', needle)]),
    );
  }
  return query.orderBy('barcode_norm', 'asc').execute();
}

export async function getJobMapping(db: Db, jobId: string, id: string): Promise<JobBarcodeMappingsTable | undefined> {
  return db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', jobId).where('id', '=', id).executeTakeFirst();
}

export async function getJobMappingByNorm(
  db: Db,
  jobId: string,
  barcodeNorm: string,
): Promise<JobBarcodeMappingsTable | undefined> {
  return db
    .selectFrom('job_barcode_mappings')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('barcode_norm', '=', barcodeNorm)
    .executeTakeFirst();
}

export async function getJobMappingsByIds(db: Db, jobId: string, ids: string[]): Promise<JobBarcodeMappingsTable[]> {
  if (ids.length === 0) return [];
  return db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', jobId).where('id', 'in', ids).execute();
}

/** The job's mapping rows whose resolution-mode column matches one of `keys`. */
export async function jobMappingsMatchingKeys(
  db: Db,
  jobId: string,
  mode: 'norm' | 'ean',
  keys: string[],
): Promise<JobBarcodeMappingsTable[]> {
  if (keys.length === 0) return [];
  const column = mode === 'ean' ? 'barcode_ean' : 'barcode_norm';
  return db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', jobId).where(column, 'in', keys).execute();
}

/** Job mappings (any job) whose barcode_norm starts with the location prefix, for the settings page. */
export async function jobMappingsUsingPrefix(db: Db, prefix: string): Promise<JobBarcodeMappingsTable[]> {
  if (prefix.length === 0) return [];
  const rows = await db.selectFrom('job_barcode_mappings').selectAll().orderBy('barcode_norm', 'asc').execute();
  return rows.filter((m) => m.barcode_norm.startsWith(prefix));
}

export interface NewJobMappingParams {
  jobId: string;
  barcodeNorm: string;
  sku: string;
  note: string | null;
  createdBySub: string;
  reason: string | null;
  now: string;
  /** Also create the global mapping (admin only; the route has already checked there is no clash). */
  alsoGlobal: boolean;
}

function touchJob(db: Db, jobId: string, now: string): CompiledQuery {
  return db.updateTable('jobs').set({ updated_at: now }).where('id', '=', jobId).compile();
}

export async function createJobMapping(
  d1: D1Database,
  db: Db,
  params: NewJobMappingParams & { globalExists: boolean },
): Promise<string> {
  const id = ulid();
  const barcodeEan = toEan13(params.barcodeNorm);
  const queries: CompiledQuery[] = [
    db
      .insertInto('job_barcode_mappings')
      .values({
        id,
        job_id: params.jobId,
        barcode_norm: params.barcodeNorm,
        barcode_ean: barcodeEan,
        sku: params.sku,
        note: params.note,
        created_by_sub: params.createdBySub,
        created_at: params.now,
        updated_at: params.now,
        promoted_at: params.alsoGlobal ? params.now : null,
      })
      .compile(),
    touchJob(db, params.jobId, params.now),
    changeLogInsert(db, {
      entityType: 'job_mapping',
      entityId: id,
      jobId: params.jobId,
      change: 'created',
      actor: params.createdBySub,
      reason: params.reason,
      at: params.now,
    }),
  ];

  if (params.alsoGlobal) {
    if (!params.globalExists) {
      const globalId = ulid();
      queries.push(
        db
          .insertInto('barcode_mappings')
          .values({
            id: globalId,
            barcode_norm: params.barcodeNorm,
            barcode_ean: barcodeEan,
            sku: params.sku,
            note: params.note,
            created_by_sub: params.createdBySub,
            created_at: params.now,
            updated_at: params.now,
          })
          .compile(),
        changeLogInsert(db, { entityType: 'mapping', entityId: globalId, change: 'created', actor: params.createdBySub, at: params.now }),
      );
    }
    queries.push(
      changeLogInsert(db, {
        entityType: 'job_mapping',
        entityId: id,
        jobId: params.jobId,
        change: 'promoted',
        actor: params.createdBySub,
        reason: params.reason,
        at: params.now,
      }),
    );
  }

  await runBatch(d1, queries);
  return id;
}

export async function updateJobMapping(
  d1: D1Database,
  db: Db,
  jobId: string,
  id: string,
  params: { sku?: string; note?: string | null },
  actor: string,
  reason: string | null,
  now: string,
): Promise<void> {
  const update: Record<string, unknown> = { updated_at: now };
  if (params.sku !== undefined) update.sku = params.sku;
  if (params.note !== undefined) update.note = params.note;
  await runBatch(d1, [
    db.updateTable('job_barcode_mappings').set(update).where('id', '=', id).where('job_id', '=', jobId).compile(),
    touchJob(db, jobId, now),
    changeLogInsert(db, { entityType: 'job_mapping', entityId: id, jobId, change: 'updated', actor, reason, at: now }),
  ]);
}

export async function deleteJobMapping(
  d1: D1Database,
  db: Db,
  jobId: string,
  id: string,
  actor: string,
  reason: string | null,
  now: string,
): Promise<void> {
  await runBatch(d1, [
    db.deleteFrom('job_barcode_mappings').where('id', '=', id).where('job_id', '=', jobId).compile(),
    touchJob(db, jobId, now),
    changeLogInsert(db, { entityType: 'job_mapping', entityId: id, jobId, change: 'deleted', actor, reason, at: now }),
  ]);
}

/** Applies a previously-previewed dry-run diff to one job's mappings. */
export async function applyJobMappingCsvImport(
  d1: D1Database,
  db: Db,
  jobId: string,
  diff: MappingCsvDiffRow[],
  existingIdByNorm: Map<string, string>,
  actor: string,
  reason: string | null,
  now: string,
): Promise<void> {
  const queries: CompiledQuery[] = [];
  for (const row of diff) {
    if (row.status === 'add') {
      const id = ulid();
      queries.push(
        db
          .insertInto('job_barcode_mappings')
          .values({
            id,
            job_id: jobId,
            barcode_norm: row.barcodeNorm,
            barcode_ean: toEan13(row.barcodeNorm),
            sku: row.sku,
            note: row.note,
            created_by_sub: actor,
            created_at: now,
            updated_at: now,
            promoted_at: null,
          })
          .compile(),
        changeLogInsert(db, { entityType: 'job_mapping', entityId: id, jobId, change: 'created', actor, reason, at: now }),
      );
    } else if (row.status === 'change') {
      const id = existingIdByNorm.get(row.barcodeNorm);
      if (!id) continue;
      queries.push(
        db
          .updateTable('job_barcode_mappings')
          .set({ sku: row.sku, note: row.note, updated_at: now })
          .where('id', '=', id)
          .where('job_id', '=', jobId)
          .compile(),
        changeLogInsert(db, { entityType: 'job_mapping', entityId: id, jobId, change: 'updated', actor, reason, at: now }),
      );
    }
  }
  if (queries.length === 0) return;
  queries.push(touchJob(db, jobId, now));
  await runBatch(d1, queries);
}

export type PromoteAction =
  | { kind: 'add'; mapping: JobBarcodeMappingsTable }
  | { kind: 'replace'; mapping: JobBarcodeMappingsTable; global: BarcodeMappingsTable }
  /** Global already has the same SKU: nothing to write, but the mapping counts as promoted. */
  | { kind: 'same'; mapping: JobBarcodeMappingsTable }
  /** SKUs differ and the admin chose to keep the global one: nothing changes. */
  | { kind: 'keep'; mapping: JobBarcodeMappingsTable };

/** Copies job mappings into the global table in one atomic batch and stamps promoted_at. */
export async function promoteJobMappings(
  d1: D1Database,
  db: Db,
  jobId: string,
  actions: PromoteAction[],
  actor: string,
  reason: string | null,
  now: string,
): Promise<void> {
  const queries: CompiledQuery[] = [];
  for (const action of actions) {
    if (action.kind === 'keep') continue;
    const { mapping } = action;

    if (action.kind === 'add') {
      const globalId = ulid();
      queries.push(
        db
          .insertInto('barcode_mappings')
          .values({
            id: globalId,
            barcode_norm: mapping.barcode_norm,
            barcode_ean: mapping.barcode_ean,
            sku: mapping.sku,
            note: mapping.note,
            created_by_sub: actor,
            created_at: now,
            updated_at: now,
          })
          .compile(),
        changeLogInsert(db, { entityType: 'mapping', entityId: globalId, change: 'created', actor, at: now }),
      );
    } else if (action.kind === 'replace') {
      queries.push(
        db
          .updateTable('barcode_mappings')
          .set({ sku: mapping.sku, note: mapping.note, updated_at: now })
          .where('id', '=', action.global.id)
          .compile(),
        changeLogInsert(db, { entityType: 'mapping', entityId: action.global.id, change: 'updated', actor, at: now }),
      );
    }

    queries.push(
      db.updateTable('job_barcode_mappings').set({ promoted_at: now }).where('id', '=', mapping.id).compile(),
      changeLogInsert(db, { entityType: 'job_mapping', entityId: mapping.id, jobId, change: 'promoted', actor, reason, at: now }),
    );
  }
  if (queries.length === 0) return;
  queries.push(touchJob(db, jobId, now));
  await runBatch(d1, queries);
}
