import type { Db } from './client';
import {
  resolutionKey,
  resolutionMode,
  resolveBarcode,
  resolveDisplayName,
  type BarcodeResolution,
} from '../domain/resolution';
import { buildSummary, type AggregationEvent, type SummaryLine } from '../domain/aggregation';
import { mappingsMatchingKeys } from './barcodeMappings';
import { existingSkuSet, namesForSkus } from './skuRefs';
import { listAllEvents } from './scanEvents';

export interface ResolvedSummaryLine extends SummaryLine {
  displayName: string;
}

/** Live per-SKU / unknown summary for an open or paused job, resolved against current mappings. */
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
  const [mappingMatches, skuSet] = await Promise.all([
    mappingsMatchingKeys(db, mode, distinctKeys),
    existingSkuSet(db, distinctKeys),
  ]);

  const matchesByKey = new Map<string, { sku: string; note: string | null }[]>();
  const noteBySku = new Map<string, string | null>();
  for (const m of mappingMatches) {
    const key = mode === 'ean' ? m.barcode_ean : m.barcode_norm;
    const list = matchesByKey.get(key) ?? [];
    list.push({ sku: m.sku, note: m.note });
    matchesByKey.set(key, list);
    if (!noteBySku.has(m.sku)) noteBySku.set(m.sku, m.note);
  }

  const resolutionCache = new Map<string, BarcodeResolution>();
  const resolve = (key: string): BarcodeResolution => {
    let r = resolutionCache.get(key);
    if (!r) {
      r = resolveBarcode({ key, skuRefExists: skuSet.has(key), mappingMatches: matchesByKey.get(key) ?? [] });
      resolutionCache.set(key, r);
    }
    return r;
  };

  const lines = buildSummary(aggEvents, resolve);

  const resolvedSkus = lines.filter((l): l is typeof l & { sku: string } => l.lineType === 'sku' && l.sku !== null).map((l) => l.sku);
  const names = await namesForSkus(db, resolvedSkus);

  return lines.map((line) => ({
    ...line,
    displayName:
      line.lineType === 'sku' && line.sku
        ? resolveDisplayName({ skuRefName: names.get(line.sku) ?? null, mappingNote: noteBySku.get(line.sku) ?? null })
        : '',
  }));
}
