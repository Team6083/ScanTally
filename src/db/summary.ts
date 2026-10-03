import type { Db } from './client';
import {
  resolutionKey,
  resolutionMode,
  resolveBarcode,
  resolveDisplayName,
  type BarcodeResolution,
  type MappingMatch,
} from '../domain/resolution';
import { buildSummary, type AggregationEvent, type SummaryLine } from '../domain/aggregation';
import { mappingsMatchingKeys } from './barcodeMappings';
import { jobMappingsMatchingKeys } from './jobBarcodeMappings';
import { existingSkuSet, namesForSkus } from './skuRefs';
import { listAllEvents } from './scanEvents';

export interface ResolvedSummaryLine extends SummaryLine {
  displayName: string;
}

function groupByKey(
  rows: Array<{ barcode_norm: string; barcode_ean: string; sku: string; note: string | null }>,
  mode: 'norm' | 'ean',
): Map<string, MappingMatch[]> {
  const byKey = new Map<string, MappingMatch[]>();
  for (const row of rows) {
    const key = mode === 'ean' ? row.barcode_ean : row.barcode_norm;
    const list = byKey.get(key) ?? [];
    list.push({ sku: row.sku, note: row.note });
    byKey.set(key, list);
  }
  return byKey;
}

/**
 * Live per-SKU / unknown summary for an open or paused job (or the recompute behind a re-freeze),
 * resolved against the job's own mappings, then the current global mappings, then the SKU list.
 */
export async function computeLiveSummary(db: Db, jobId: string, normalizeUpcEan: boolean): Promise<ResolvedSummaryLine[]> {
  const events = await listAllEvents(db, jobId);
  const mode = resolutionMode(normalizeUpcEan);

  const aggEvents: AggregationEvent[] = events.map((e) => ({
    id: e.id,
    kind: e.kind,
    key: resolutionKey(mode, e.barcode_norm, e.barcode_ean),
    quantity: e.quantity,
    voidsEventId: e.voids_event_id,
    late: e.late === 1,
    lateDecision: e.late_decision,
  }));

  const distinctKeys = [...new Set(aggEvents.filter((e) => e.kind !== 'void').map((e) => e.key))];
  const [jobMappingRows, globalMappingRows, skuSet] = await Promise.all([
    jobMappingsMatchingKeys(db, jobId, mode, distinctKeys),
    mappingsMatchingKeys(db, mode, distinctKeys),
    existingSkuSet(db, distinctKeys),
  ]);

  const jobMatches = groupByKey(jobMappingRows, mode);
  const globalMatches = groupByKey(globalMappingRows, mode);

  const resolutionCache = new Map<string, BarcodeResolution>();
  const resolve = (key: string): BarcodeResolution => {
    let r = resolutionCache.get(key);
    if (!r) {
      r = resolveBarcode({
        key,
        skuRefExists: skuSet.has(key),
        jobMappingMatches: jobMatches.get(key) ?? [],
        globalMappingMatches: globalMatches.get(key) ?? [],
      });
      resolutionCache.set(key, r);
    }
    return r;
  };

  const lines = buildSummary(aggEvents, resolve);

  const resolvedSkus = lines.filter((l): l is typeof l & { sku: string } => l.lineType === 'sku' && l.sku !== null).map((l) => l.sku);
  const names = await namesForSkus(db, resolvedSkus);

  // A line's fallback display name is the note of the first (sorted) contributing barcode that has one.
  const noteFor = (line: SummaryLine): string | null => {
    for (const { barcode } of line.barcodes) {
      const r = resolve(barcode);
      if (r.kind === 'resolved' && r.mappingNote !== null) return r.mappingNote;
    }
    return null;
  };

  return lines.map((line) => ({
    ...line,
    displayName:
      line.lineType === 'sku' && line.sku
        ? resolveDisplayName({ skuRefName: names.get(line.sku) ?? null, mappingNote: noteFor(line) })
        : '',
  }));
}
