import type { Db } from './client';
import type { JobsTable, ScanEventsTable } from './schema';
import { mappingsMatchingKeys } from './barcodeMappings';
import { existingSkuSet } from './skuRefs';
import { listAllEvents } from './scanEvents';
import { getFrozenLines, frozenLineToSummary } from './jobResultLines';
import { computeLiveSummary, groupByKey, loadJobConverter } from './summary';
import { getLocationPrefix } from './settings';
import { listGlobalRuleRows, ruleFromRow } from './conversionRules';
import { createConverter, type ConversionResult, type ConversionRule, type ConversionWarning } from '../domain/conversion';
import { diffBarcodeOutcomes, type BarcodeChange } from '../domain/impact';
import { resolveBarcode, resolutionKey, resolutionMode, type BarcodeResolution, type ResolutionMode } from '../domain/resolution';
import { toEan13 } from '../domain/normalization';

/** Resolves converted codes against the global mappings and the SKU list only (no job layer). */
export async function resolveGlobally(db: Db, mode: ResolutionMode, codes: string[]): Promise<Map<string, BarcodeResolution>> {
  const keys = [...new Set(codes)].filter((k) => k !== '');
  const [rows, skus] = await Promise.all([mappingsMatchingKeys(db, mode, keys), existingSkuSet(db, keys)]);
  const matches = groupByKey(rows, mode);
  return new Map(
    keys.map((key) => [key, resolveBarcode({ key, skuRefExists: skus.has(key), jobMappingMatches: [], globalMappingMatches: matches.get(key) ?? [] })]),
  );
}

/**
 * The text a mapping form would show as "converted to": the code the current rules rewrite the
 * entered barcode to, or null when no rule changes it. `norm` is the normalized barcode.
 */
export async function convertedBarcodeHints(db: Db, eanMode: boolean, norms: string[]): Promise<Map<string, string | null>> {
  const convert = await loadJobConverter(db, { normalize_upc_ean: eanMode ? 1 : 0 });
  return new Map(
    norms.map((norm) => {
      const key = eanMode ? toEan13(norm) : norm;
      const r = convert(key);
      return [norm, r.ruleId !== null && r.convertedCode !== key ? r.convertedCode : null];
    }),
  );
}

// --- Impact ------------------------------------------------------------------------------------

export const IMPACT_CHANGE_LIMIT = 20;

export interface ImpactChange extends BarcodeChange {
  jobId: string;
  jobName: string;
}

export interface ImpactReport {
  jobsAffected: number;
  barcodesAffected: number;
  changes: ImpactChange[];
}

/** Compares the live summary of every unfinished job under the current rules and under `draft` (already validated). */
export async function computeImpact(db: Db, draft: ConversionRule[]): Promise<ImpactReport> {
  const [current, locationPrefix, jobs] = await Promise.all([
    listGlobalRuleRows(db).then((rows) => rows.map(ruleFromRow)),
    getLocationPrefix(db),
    db.selectFrom('jobs').selectAll().where('status', '!=', 'closed').orderBy('created_at', 'asc').execute(),
  ]);

  const report: ImpactReport = { jobsAffected: 0, barcodesAffected: 0, changes: [] };
  for (const job of jobs) {
    const events = await listAllEvents(db, job.id);
    if (events.length === 0) continue;
    const eanMode = job.normalize_upc_ean === 1;
    const [before, after] = await Promise.all([
      computeLiveSummary(db, job, { events, convert: createConverter(current, { locationPrefix, eanMode }) }),
      computeLiveSummary(db, job, { events, convert: createConverter(draft, { locationPrefix, eanMode }) }),
    ]);
    const changes = diffBarcodeOutcomes(before, after);
    if (changes.length === 0) continue;
    report.jobsAffected += 1;
    report.barcodesAffected += changes.length;
    for (const c of changes) {
      if (report.changes.length < IMPACT_CHANGE_LIMIT) report.changes.push({ jobId: job.id, jobName: job.name, ...c });
    }
  }
  return report;
}

// --- Per-event conversion ------------------------------------------------------------------------

export interface EventConversion {
  convertedCode: string;
  ruleId: string | null;
  multiplier: number;
  /** quantity x multiplier; null when the event has no quantity (void). */
  effectiveQuantity: number | null;
  warnings: ConversionWarning[];
}

/**
 * Per-event conversion for a job. Open and paused jobs use the current rules. A closed job reports
 * what its frozen result recorded when the event's raw key appears there, and the current rules for
 * keys that do not (e.g. rows frozen before conversion rules hold the key with defaults).
 */
export async function loadEventConversion(
  db: Db,
  job: Pick<JobsTable, 'id' | 'status' | 'normalize_upc_ean'>,
): Promise<(e: Pick<ScanEventsTable, 'barcode_norm' | 'barcode_ean' | 'quantity'>) => EventConversion> {
  const eanMode = job.normalize_upc_ean === 1;
  const mode = resolutionMode(eanMode);
  const convert = await loadJobConverter(db, job);
  const frozen = new Map<string, ConversionResult>();
  if (job.status === 'closed') {
    for (const row of await getFrozenLines(db, job.id)) {
      for (const b of frozenLineToSummary(row).barcodes) {
        frozen.set(b.barcode, { convertedCode: b.convertedCode, ruleId: b.ruleId, multiplier: b.multiplier, warnings: b.warnings, empty: b.convertedCode === '' });
      }
    }
  }
  return (e) => {
    const key = resolutionKey(mode, e.barcode_norm, e.barcode_ean);
    const r = frozen.get(key) ?? convert(key);
    return {
      convertedCode: r.convertedCode,
      ruleId: r.ruleId,
      multiplier: r.multiplier,
      effectiveQuantity: e.quantity === null ? null : e.quantity * r.multiplier,
      warnings: r.warnings,
    };
  };
}
