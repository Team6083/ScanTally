import { ulid } from 'ulid';
import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import type { BarcodeMappingsTable } from './schema';
import type { MappingCsvDiffRow } from '../domain/csv';
import { toEan13 } from '../domain/normalization';
import { encodeCursor, decodeCursor } from '../shared/cursor';
import { sql } from 'kysely';

export async function listMappings(db: Db, search?: string): Promise<BarcodeMappingsTable[]> {
  let query = db.selectFrom('barcode_mappings').selectAll();
  if (search) {
    const needle = `%${search}%`;
    query = query.where((eb) =>
      eb.or([eb('barcode_norm', 'like', needle), eb('sku', 'like', needle), eb('note', 'like', needle)]),
    );
  }
  return query.orderBy('barcode_norm', 'asc').execute();
}

export async function getMappingById(db: Db, id: string): Promise<BarcodeMappingsTable | undefined> {
  return db.selectFrom('barcode_mappings').selectAll().where('id', '=', id).executeTakeFirst();
}

export async function getMappingByNorm(db: Db, barcodeNorm: string): Promise<BarcodeMappingsTable | undefined> {
  return db.selectFrom('barcode_mappings').selectAll().where('barcode_norm', '=', barcodeNorm).executeTakeFirst();
}

/** All mapping rows whose resolution-mode column matches one of `keys` (for resolving a job's events). */
export async function mappingsMatchingKeys(db: Db, mode: 'norm' | 'ean', keys: string[]): Promise<BarcodeMappingsTable[]> {
  if (keys.length === 0) return [];
  const column = mode === 'ean' ? 'barcode_ean' : 'barcode_norm';
  return db.selectFrom('barcode_mappings').selectAll().where(column, 'in', keys).execute();
}

/** EAN-form conflicts: two mappings sharing a barcode_ean but pointing at different SKUs. */
export async function conflictingMappings(db: Db): Promise<BarcodeMappingsTable[]> {
  const rows = await db.selectFrom('barcode_mappings').selectAll().execute();
  const byEan = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = byEan.get(row.barcode_ean) ?? new Set<string>();
    set.add(row.sku);
    byEan.set(row.barcode_ean, set);
  }
  const conflictingEans = new Set([...byEan.entries()].filter(([, skus]) => skus.size > 1).map(([ean]) => ean));
  return rows.filter((row) => conflictingEans.has(row.barcode_ean));
}

/**
 * For each global mapping, how many unfinished jobs have a job mapping of their own for the same
 * barcode (compared on the column the job resolves by, so EAN-mode jobs match on barcode_ean).
 */
export async function countOverridingJobs(db: Db): Promise<Map<string, number>> {
  const result = await sql<{ id: string; jobs: number }>`
    SELECT gm.id AS id, COUNT(DISTINCT jm.job_id) AS jobs
    FROM barcode_mappings gm
    JOIN job_barcode_mappings jm
    JOIN jobs j ON j.id = jm.job_id
    WHERE j.status != 'closed'
      AND ((j.normalize_upc_ean = 1 AND jm.barcode_ean = gm.barcode_ean)
        OR (j.normalize_upc_ean = 0 AND jm.barcode_norm = gm.barcode_norm))
    GROUP BY gm.id
  `.execute(db);
  return new Map(result.rows.map((r) => [r.id, Number(r.jobs)]));
}

export interface NewMappingParams {
  barcodeNorm: string;
  sku: string;
  note: string | null;
  createdBySub: string;
  now: string;
}

export async function createMapping(d1: D1Database, db: Db, params: NewMappingParams): Promise<string> {
  const id = ulid();
  await runBatch(d1, [
    db
      .insertInto('barcode_mappings')
      .values({
        id,
        barcode_norm: params.barcodeNorm,
        barcode_ean: toEan13(params.barcodeNorm),
        sku: params.sku,
        note: params.note,
        created_by_sub: params.createdBySub,
        created_at: params.now,
        updated_at: params.now,
      })
      .compile(),
    changeLogInsert(db, { entityType: 'mapping', entityId: id, change: 'created', actor: params.createdBySub, at: params.now }),
  ]);
  return id;
}

export async function updateMapping(
  d1: D1Database,
  db: Db,
  id: string,
  params: { sku?: string; note?: string | null },
  actor: string,
  now: string,
): Promise<void> {
  const update: Record<string, unknown> = { updated_at: now };
  if (params.sku !== undefined) update.sku = params.sku;
  if (params.note !== undefined) update.note = params.note;
  await runBatch(d1, [
    db.updateTable('barcode_mappings').set(update).where('id', '=', id).compile(),
    changeLogInsert(db, { entityType: 'mapping', entityId: id, change: 'updated', actor, at: now }),
  ]);
}

export async function deleteMapping(d1: D1Database, db: Db, id: string, actor: string, now: string): Promise<void> {
  await runBatch(d1, [
    db.deleteFrom('barcode_mappings').where('id', '=', id).compile(),
    changeLogInsert(db, { entityType: 'mapping', entityId: id, change: 'deleted', actor, at: now }),
  ]);
}

/** Applies a previously-previewed dry-run diff: inserts "add" rows, updates "change" rows. */
export async function applyMappingCsvImport(
  d1: D1Database,
  db: Db,
  diff: MappingCsvDiffRow[],
  existingIdByNorm: Map<string, string>,
  actor: string,
  now: string,
): Promise<void> {
  const queries = [];
  for (const row of diff) {
    if (row.status === 'add') {
      const id = ulid();
      queries.push(
        db
          .insertInto('barcode_mappings')
          .values({
            id,
            barcode_norm: row.barcodeNorm,
            barcode_ean: toEan13(row.barcodeNorm),
            sku: row.sku,
            note: row.note,
            created_by_sub: actor,
            created_at: now,
            updated_at: now,
          })
          .compile(),
        changeLogInsert(db, { entityType: 'mapping', entityId: id, change: 'created', actor, at: now }),
      );
    } else if (row.status === 'change') {
      const id = existingIdByNorm.get(row.barcodeNorm);
      if (!id) continue;
      queries.push(
        db.updateTable('barcode_mappings').set({ sku: row.sku, note: row.note, updated_at: now }).where('id', '=', id).compile(),
        changeLogInsert(db, { entityType: 'mapping', entityId: id, change: 'updated', actor, at: now }),
      );
    }
  }
  await runBatch(d1, queries);
}

export async function listMappingsUpdatedSince(
  db: Db,
  since: string | undefined,
  cursor: string | undefined,
  limit: number,
): Promise<{ rows: BarcodeMappingsTable[]; nextCursor: string | null }> {
  let query = db.selectFrom('barcode_mappings').selectAll();
  if (since) query = query.where('updated_at', '>=', since);
  if (cursor) {
    const [at, id] = decodeCursor(cursor);
    query = query.where((eb) => eb.or([eb('updated_at', '>', at ?? ''), eb.and([eb('updated_at', '=', at ?? ''), eb('id', '>', id ?? '')])]));
  }
  const rows = await query.orderBy('updated_at', 'asc').orderBy('id', 'asc').limit(limit + 1).execute();
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  return { rows: page, nextCursor: hasMore && last ? encodeCursor([last.updated_at, last.id]) : null };
}
