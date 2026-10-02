/**
 * Barcode -> SKU resolution. Pure, no I/O — see spec.md "Barcode normalization and resolution".
 *
 * Callers fetch the candidate mapping rows and whether the key exactly matches a sku_refs row,
 * then pass that data in here; this module only implements the decision rules.
 */

export type ResolutionMode = 'norm' | 'ean';

export interface MappingMatch {
  sku: string;
  note: string | null;
}

export type BarcodeResolution =
  | { kind: 'resolved'; sku: string; mappingNote: string | null }
  | { kind: 'unknown'; reason: 'unmapped' | 'ambiguous' };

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
  mappingMatches: MappingMatch[];
}

export function resolveBarcode({ skuRefExists, key, mappingMatches }: ResolveBarcodeParams): BarcodeResolution {
  const distinctSkus = [...new Set(mappingMatches.map((m) => m.sku))];

  if (distinctSkus.length === 1) {
    const sku = distinctSkus[0] as string;
    const mappingNote = mappingMatches.find((m) => m.sku === sku)?.note ?? null;
    return { kind: 'resolved', sku, mappingNote };
  }

  if (distinctSkus.length > 1) {
    return { kind: 'unknown', reason: 'ambiguous' };
  }

  if (skuRefExists) {
    return { kind: 'resolved', sku: key, mappingNote: null };
  }

  return { kind: 'unknown', reason: 'unmapped' };
}

/** Display name comes from sku_refs when present, else the mapping note, else empty. */
export function resolveDisplayName(params: { skuRefName: string | null; mappingNote: string | null }): string {
  return params.skuRefName ?? params.mappingNote ?? '';
}
