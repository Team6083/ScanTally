/**
 * Barcode -> SKU resolution. Pure, no I/O.
 *
 * Resolution is layered: job mapping -> global mapping -> SKU reference list -> unknown. The first
 * layer that has an answer wins and later layers are never consulted, so a job mapping can
 * override a global one (even pointing it at another SKU). Ambiguity is judged within each layer.
 *
 * The key resolved here is the converted code (see conversion.ts), not the raw scan.
 *
 * Callers fetch the candidate rows per layer and whether the key exactly matches a sku_refs row,
 * then pass that data in here; this module only implements the decision rules.
 */

export type ResolutionMode = 'norm' | 'ean';

export type ResolutionSource = 'job_mapping' | 'global_mapping' | 'sku_ref';

export interface MappingMatch {
  sku: string;
  note: string | null;
}

/** conversion_empty is decided by the conversion step, never by resolveBarcode(). */
export type UnknownReasonCode = 'unmapped' | 'ambiguous' | 'conversion_empty';

export type BarcodeResolution =
  | { kind: 'resolved'; sku: string; mappingNote: string | null; source: ResolutionSource }
  | { kind: 'unknown'; reason: UnknownReasonCode };

/** The column to match mappings/grouping against, per the job's normalize_upc_ean switch. */
export function resolutionMode(normalizeUpcEan: boolean): ResolutionMode {
  return normalizeUpcEan ? 'ean' : 'norm';
}

export function resolutionKey(mode: ResolutionMode, barcodeNorm: string, barcodeEan: string): string {
  return mode === 'ean' ? barcodeEan : barcodeNorm;
}

export interface ResolveBarcodeParams {
  /** key (= resolutionKey() value) exactly matches a sku_refs.sku (case-sensitive). */
  skuRefExists: boolean;
  key: string;
  /** Mapping rows of this job whose key column matches. */
  jobMappingMatches: MappingMatch[];
  /** Global mapping rows whose key column matches. */
  globalMappingMatches: MappingMatch[];
}

type LayerResult =
  | { kind: 'none' }
  | { kind: 'ambiguous' }
  | { kind: 'resolved'; sku: string; note: string | null };

function resolveLayer(matches: MappingMatch[]): LayerResult {
  const distinctSkus = [...new Set(matches.map((m) => m.sku))];
  if (distinctSkus.length === 0) return { kind: 'none' };
  if (distinctSkus.length > 1) return { kind: 'ambiguous' };
  const sku = distinctSkus[0] as string;
  return { kind: 'resolved', sku, note: matches.find((m) => m.sku === sku)?.note ?? null };
}

export function resolveBarcode({
  skuRefExists,
  key,
  jobMappingMatches,
  globalMappingMatches,
}: ResolveBarcodeParams): BarcodeResolution {
  const layers: Array<[ResolutionSource, LayerResult]> = [
    ['job_mapping', resolveLayer(jobMappingMatches)],
    ['global_mapping', resolveLayer(globalMappingMatches)],
  ];

  for (const [source, result] of layers) {
    if (result.kind === 'ambiguous') return { kind: 'unknown', reason: 'ambiguous' };
    if (result.kind === 'resolved') {
      return { kind: 'resolved', sku: result.sku, mappingNote: result.note, source };
    }
  }

  if (skuRefExists) {
    return { kind: 'resolved', sku: key, mappingNote: null, source: 'sku_ref' };
  }

  return { kind: 'unknown', reason: 'unmapped' };
}

/** Display name comes from sku_refs when present, else the mapping note, else empty. */
export function resolveDisplayName(params: { skuRefName: string | null; mappingNote: string | null }): string {
  return params.skuRefName ?? params.mappingNote ?? '';
}
