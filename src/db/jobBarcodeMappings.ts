import { ulid } from 'ulid';
import { sql, type CompiledQuery, type RawBuilder } from 'kysely';
import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert, changeLogInsertWhere } from './changeLog';
import type { BarcodeMappingsTable, JobBarcodeMappingsTable } from './schema';
import type { MappingCsvDiffRow } from '../domain/csv';
import { toEan13 } from '../domain/normalization';
import { resolutionKey, type ResolutionMode } from '../domain/resolution';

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
  /** The column the job resolves barcodes by; no two of its mappings may share a value in it. */
  mode: ResolutionMode;
}

/** Another mapping of the job already claims this barcode (on the job's resolution column). */
export class DuplicateJobMappingError extends Error {
  constructor(public readonly sku: string | null) {
    super('This job already has a mapping for this barcode');
  }
}

/** True while no mapping of the job has `key` in the resolution column of `mode`. */
function keyIsFree(jobId: string, mode: ResolutionMode, key: string): RawBuilder<unknown> {
  const column = mode === 'ean' ? 'barcode_ean' : 'barcode_norm';
  return sql`not exists (select 1 from job_barcode_mappings where job_id = ${jobId} and ${sql.ref(column)} = ${key})`;
}

function mappingExists(id: string): RawBuilder<unknown> {
  return sql`exists (select 1 from job_barcode_mappings where id = ${id})`;
}

/**
 * Inserts a job mapping only if the key is still free. The check and the insert are one SQL
 * statement, and D1 runs statements one at a time, so two concurrent saves of the two spellings of
 * one barcode cannot both succeed (a route-level check followed by a plain insert could).
 */
function insertJobMappingIfKeyFree(
  db: Db,
  row: { id: string; jobId: string; barcodeNorm: string; sku: string; note: string | null; actor: string; now: string; promotedAt: string | null },
  mode: ResolutionMode,
): CompiledQuery {
  const barcodeEan = toEan13(row.barcodeNorm);
  const key = resolutionKey(mode, row.barcodeNorm, barcodeEan);
  return sql`insert into job_barcode_mappings
      (id, job_id, barcode_norm, barcode_ean, sku, note, created_by_sub, created_at, updated_at, promoted_at)
    select ${row.id}, ${row.jobId}, ${row.barcodeNorm}, ${barcodeEan}, ${row.sku}, ${row.note}, ${row.actor}, ${row.now}, ${row.now}, ${row.promotedAt}
    where ${keyIsFree(row.jobId, mode, key)}`.compile(db);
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
  const written = mappingExists(id);
  // Everything after the first statement is conditional on the mapping having been inserted, so a
  // lost race leaves no trace (no change_log row, no global mapping, no job touch).
  const queries: CompiledQuery[] = [
    insertJobMappingIfKeyFree(
      db,
      {
        id,
        jobId: params.jobId,
        barcodeNorm: params.barcodeNorm,
        sku: params.sku,
        note: params.note,
        actor: params.createdBySub,
        now: params.now,
        promotedAt: params.alsoGlobal ? params.now : null,
      },
      params.mode,
    ),
    sql`update jobs set updated_at = ${params.now} where id = ${params.jobId} and ${written}`.compile(db),
    changeLogInsertWhere(
      db,
      { entityType: 'job_mapping', entityId: id, jobId: params.jobId, change: 'created', actor: params.createdBySub, reason: params.reason, at: params.now },
      written,
    ),
  ];

  if (params.alsoGlobal) {
    if (!params.globalExists) {
      const globalId = ulid();
      queries.push(
        sql`insert into barcode_mappings (id, barcode_norm, barcode_ean, sku, note, created_by_sub, created_at, updated_at)
          select ${globalId}, ${params.barcodeNorm}, ${barcodeEan}, ${params.sku}, ${params.note}, ${params.createdBySub}, ${params.now}, ${params.now}
          where ${written}`.compile(db),
        changeLogInsertWhere(
          db,
          { entityType: 'mapping', entityId: globalId, change: 'created', actor: params.createdBySub, at: params.now },
          written,
        ),
      );
    }
    queries.push(
      changeLogInsertWhere(
        db,
        { entityType: 'job_mapping', entityId: id, jobId: params.jobId, change: 'promoted', actor: params.createdBySub, reason: params.reason, at: params.now },
        written,
      ),
    );
  }

  const results = await runBatch(d1, queries);
  if (results[0]?.meta.changes === 0) {
    const key = resolutionKey(params.mode, params.barcodeNorm, barcodeEan);
    const winner = (await jobMappingsMatchingKeys(db, params.jobId, params.mode, [key]))[0];
    throw new DuplicateJobMappingError(winner?.sku ?? null);
  }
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

/**
 * Applies a previously-previewed dry-run diff to one job's mappings. Returns the row number of
 * every add that was skipped because its barcode (on the job's resolution column) was already taken,
 * by another writer after the preview or by an earlier add of the same diff.
 */
export async function applyJobMappingCsvImport(
  d1: D1Database,
  db: Db,
  jobId: string,
  diff: MappingCsvDiffRow[],
  existingIdByNorm: Map<string, string>,
  actor: string,
  reason: string | null,
  now: string,
  mode: ResolutionMode,
): Promise<Set<number>> {
  const queries: CompiledQuery[] = [];
  /** Statement index of each add's insert, to find the ones that wrote nothing. */
  const addIndexes: Array<{ index: number; id: string; rowNumber: number }> = [];
  let hasOtherWrites = false;
  for (const row of diff) {
    if (row.status === 'add') {
      const id = ulid();
      addIndexes.push({ index: queries.length, id, rowNumber: row.rowNumber });
      queries.push(
        insertJobMappingIfKeyFree(
          db,
          { id, jobId, barcodeNorm: row.barcodeNorm, sku: row.sku, note: row.note, actor, now, promotedAt: null },
          mode,
        ),
        changeLogInsertWhere(db, { entityType: 'job_mapping', entityId: id, jobId, change: 'created', actor, reason, at: now }, mappingExists(id)),
      );
    } else if (row.status === 'change') {
      const id = existingIdByNorm.get(row.barcodeNorm);
      if (!id) continue;
      hasOtherWrites = true;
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
  if (queries.length === 0) return new Set();
  // Touch the job only if something took effect: a change, or at least one add that landed. Adds of
  // this import carry created_at = now and created_by_sub = actor; matching on those keeps the bound
  // parameter count fixed (D1 allows 100 per statement, and an import can have more adds than that).
  // Without a change row, every statement so far is an add, so the guard is always meaningful.
  queries.push(
    hasOtherWrites
      ? touchJob(db, jobId, now)
      : sql`update jobs set updated_at = ${now} where id = ${jobId}
          and exists (select 1 from job_barcode_mappings where job_id = ${jobId} and created_at = ${now} and created_by_sub = ${actor})`.compile(db),
  );
  const results = await runBatch(d1, queries);
  // Adds whose barcode was already taken are skipped, not applied.
  return new Set(addIndexes.filter((a) => results[a.index]?.meta.changes === 0).map((a) => a.rowNumber));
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
