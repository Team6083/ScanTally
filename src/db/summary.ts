import type { Db } from './client';
import {
  resolutionKey,
  resolutionMode,
  resolveBarcode,
  resolveDisplayName,
  type BarcodeResolution,
  type MappingMatch,
} from '../domain/resolution';
import { createConverter } from '../domain/conversion';
import type { ConversionResult } from '../domain/conversion';
import { buildSummary, type AggregationEvent, type SummaryLine } from '../domain/aggregation';
import { mappingsMatchingKeys } from './barcodeMappings';
import { jobMappingsMatchingKeys } from './jobBarcodeMappings';
import { existingSkuSet, namesForSkus } from './skuRefs';
import { listAllEvents } from './scanEvents';
import { listEnabledGlobalRules } from './conversionRules';
import { getLocationPrefix } from './settings';
import type { JobsTable, ScanEventsTable } from './schema';

export interface ResolvedSummaryLine extends SummaryLine {
  displayName: string;
}

export function groupByKey(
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

/** The job columns that decide how its events are grouped into lines. */
export type SummaryJob = Pick<JobsTable, 'id' | 'normalize_upc_ean' | 'sku_resolution' | 'location_switching'>;

/** Converts raw resolution keys for this job with the global rules as they are right now. */
export async function loadJobConverter(db: Db, job: Pick<JobsTable, 'normalize_upc_ean'>): Promise<(key: string) => ConversionResult> {
  const [rules, locationPrefix] = await Promise.all([listEnabledGlobalRules(db), getLocationPrefix(db)]);
  const convertOne = createConverter(rules, { locationPrefix, eanMode: job.normalize_upc_ean === 1 });
  const cache = new Map<string, ConversionResult>();
  return (key) => {
    let r = cache.get(key);
    if (!r) {
      r = convertOne(key);
      cache.set(key, r);
    }
    return r;
  };
}

export interface SummaryPreload {
  events?: ScanEventsTable[];
  /** Pass the converter a caller already loaded so both agree on one snapshot of the rules. */
  convert?: (key: string) => ConversionResult;
}

/**
 * Live per-SKU / barcode / unknown summary for an open or paused job (or the recompute behind a
 * re-freeze). Barcodes are first rewritten by the global conversion rules (the quantity is scaled by
 * the rule's multiplier), and the converted code is what resolves. With SKU resolution on, it resolves against the job's own mappings, then the
 * current global mappings, then the SKU list; with it off, no mapping is consulted and every converted
 * code is its own line.
 */
export async function computeLiveSummary(db: Db, job: SummaryJob, preload: SummaryPreload = {}): Promise<ResolvedSummaryLine[]> {
  const jobId = job.id;
  const skuResolution = job.sku_resolution === 1;
  const events = preload.events ?? (await listAllEvents(db, jobId));
  const convert = preload.convert ?? (await loadJobConverter(db, job));
  const mode = resolutionMode(job.normalize_upc_ean === 1);

  const aggEvents: AggregationEvent[] = events.map((e) => ({
    id: e.id,
    kind: e.kind,
    key: resolutionKey(mode, e.barcode_norm, e.barcode_ean),
    quantity: e.quantity,
    voidsEventId: e.voids_event_id,
    location: e.location,
    late: e.late === 1,
    lateDecision: e.late_decision,
  }));

  // Mappings are keyed by the converted code; an empty one is unknown without a lookup.
  const distinctKeys = skuResolution
    ? [...new Set(aggEvents.filter((e) => e.kind !== 'void').map((e) => convert(e.key).convertedCode))].filter((k) => k !== '')
    : [];
  const [jobMappingRows, globalMappingRows, skuSet] = skuResolution
    ? await Promise.all([
        jobMappingsMatchingKeys(db, jobId, mode, distinctKeys),
        mappingsMatchingKeys(db, mode, distinctKeys),
        existingSkuSet(db, distinctKeys),
      ])
    : [[], [], new Set<string>()];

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

  const lines = buildSummary(aggEvents, resolve, { skuResolution, locationSwitching: job.location_switching === 1, convert });

  const resolvedSkus = lines.filter((l): l is typeof l & { sku: string } => l.lineType === 'sku' && l.sku !== null).map((l) => l.sku);
  const names = await namesForSkus(db, resolvedSkus);

  // A line's fallback display name is the note of the first (sorted) contributing barcode that has one.
  const noteFor = (line: SummaryLine): string | null => {
    for (const { convertedCode } of line.barcodes) {
      const r = resolve(convertedCode);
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
