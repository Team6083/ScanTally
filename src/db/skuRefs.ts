import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import type { SkuRefsTable } from './schema';
import type { SkuCsvDiffRow } from '../domain/csv';

export async function listSkuRefs(db: Db): Promise<SkuRefsTable[]> {
  return db.selectFrom('sku_refs').selectAll().orderBy('sku', 'asc').execute();
}

export async function getSkuRef(db: Db, sku: string): Promise<SkuRefsTable | undefined> {
  return db.selectFrom('sku_refs').selectAll().where('sku', '=', sku).executeTakeFirst();
}

/** Which of `skus` exist in sku_refs (exact, case-sensitive). */
export async function existingSkuSet(db: Db, skus: string[]): Promise<Set<string>> {
  if (skus.length === 0) return new Set();
  const rows = await db.selectFrom('sku_refs').select('sku').where('sku', 'in', skus).execute();
  return new Set(rows.map((r) => r.sku));
}

/** Names for a set of resolved SKUs, used for display-name resolution. */
export async function namesForSkus(db: Db, skus: string[]): Promise<Map<string, string>> {
  if (skus.length === 0) return new Map();
  const rows = await db.selectFrom('sku_refs').select(['sku', 'name']).where('sku', 'in', skus).execute();
  return new Map(rows.map((r) => [r.sku, r.name]));
}

/** Applies the diff of a SKU import (diffSkuCsv); SKUs it does not mention are left alone. */
export async function applySkuCsvImport(d1: D1Database, db: Db, diff: SkuCsvDiffRow[], actor: string, now: string): Promise<void> {
  const queries = [];
  for (const row of diff) {
    if (row.status === 'add') {
      queries.push(
        db.insertInto('sku_refs').values({ sku: row.sku, name: row.name, imported_at: now }).compile(),
        changeLogInsert(db, { entityType: 'sku_ref', entityId: row.sku, change: 'created', actor, at: now }),
      );
    } else if (row.status === 'change') {
      queries.push(
        db.updateTable('sku_refs').set({ name: row.name, imported_at: now }).where('sku', '=', row.sku).compile(),
        changeLogInsert(db, { entityType: 'sku_ref', entityId: row.sku, change: 'updated', actor, at: now }),
      );
    } else if (row.status === 'remove') {
      queries.push(
        db.deleteFrom('sku_refs').where('sku', '=', row.sku).compile(),
        changeLogInsert(db, { entityType: 'sku_ref', entityId: row.sku, change: 'deleted', actor, at: now }),
      );
    }
  }
  await runBatch(d1, queries);
}
