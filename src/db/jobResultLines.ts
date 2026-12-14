import type { CompiledQuery } from 'kysely';
import type { Db } from './client';
import type { JobResultLinesTable } from './schema';
import type { ResolvedSummaryLine } from './summary';
import type { SummaryBarcode } from '../domain/aggregation';

export function freezeLinesQueries(db: Db, jobId: string, lines: ResolvedSummaryLine[], frozenAt: string): CompiledQuery[] {
  return [
    db.deleteFrom('job_result_lines').where('job_id', '=', jobId).compile(),
    ...lines.map((l) =>
      db
        .insertInto('job_result_lines')
        .values({
          job_id: jobId,
          line_key: l.lineKey,
          line_type: l.lineType,
          sku: l.sku,
          display_name: l.displayName,
          quantity: l.quantity,
          barcodes: JSON.stringify(l.barcodes),
          unknown_reason: l.unknownReason,
          location: l.location,
          frozen_at: frozenAt,
        })
        .compile(),
    ),
  ];
}

export async function getFrozenLines(db: Db, jobId: string): Promise<JobResultLinesTable[]> {
  return db.selectFrom('job_result_lines').selectAll().where('job_id', '=', jobId).orderBy('line_key', 'asc').execute();
}

type StoredBarcode = Pick<SummaryBarcode, 'barcode' | 'source'> & Partial<SummaryBarcode>;

/**
 * Rows frozen before conversion rules hold only { barcode, source }: no rule applied, the code is the
 * barcode and the multiplier 1. Their per-barcode effective quantity is the line quantity when the
 * line has a single barcode, and null otherwise because the split was never stored.
 */
function barcodesFromStored(stored: StoredBarcode[], lineQuantity: number): SummaryBarcode[] {
  return stored.map((b) => ({
    barcode: b.barcode,
    source: b.source,
    ruleId: b.ruleId ?? null,
    convertedCode: b.convertedCode ?? b.barcode,
    multiplier: b.multiplier ?? 1,
    effectiveQuantity: b.effectiveQuantity !== undefined ? b.effectiveQuantity : stored.length === 1 ? lineQuantity : null,
    warnings: b.warnings ?? [],
  }));
}

export function frozenLineToSummary(row: JobResultLinesTable): ResolvedSummaryLine {
  return {
    lineKey: row.line_key,
    lineType: row.line_type,
    location: row.location,
    sku: row.sku,
    displayName: row.display_name ?? '',
    quantity: row.quantity,
    barcodes: barcodesFromStored(JSON.parse(row.barcodes) as StoredBarcode[], row.quantity),
    unknownReason: row.unknown_reason,
  };
}
