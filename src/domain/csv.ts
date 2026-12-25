/**
 * CSV parsing and dry-run diffing for barcode mapping and SKU reference imports.
 * Pure, no I/O.
 */

import { normalizeBarcode, toEan13 } from './normalization';
import { resolutionKey, type ResolutionMode } from './resolution';

/** Minimal RFC4180 parser: quoted fields, doubled-quote escaping, CRLF/CR/LF line endings. */
export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (i < input.length) {
    const c = input[i];
    if (inQuotes) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (c === ',') {
      endField();
      i += 1;
      continue;
    }
    if (c === '\r') {
      if (input[i + 1] === '\n') i += 1;
      endRow();
      i += 1;
      continue;
    }
    if (c === '\n') {
      endRow();
      i += 1;
      continue;
    }
    field += c;
    i += 1;
  }

  if (field.length > 0 || row.length > 0) endRow();
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

function col(header: string[], name: string): number {
  return header.findIndex((h) => h.trim().toLowerCase() === name);
}

// --- Serialization (CSV exports) ------------------------------------------------------------

function toCsvField(value: string): string {
  return /["\n\r,]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(toCsvField).join(',')).join('\r\n') + '\r\n';
}

export function withBom(csv: string): string {
  return String.fromCharCode(0xfeff) + csv;
}

// --- Barcode mapping import ---------------------------------------------------------------

export interface MappingCsvRow {
  rowNumber: number;
  barcode: string;
  sku: string;
  note: string | null;
}

export interface MappingCsvParseResult {
  rows: MappingCsvRow[];
  error?: 'missing_header';
}

export function parseMappingCsv(text: string): MappingCsvParseResult {
  const records = parseCsv(text);
  const header = records[0];
  if (!header) return { rows: [], error: 'missing_header' };
  const barcodeCol = col(header, 'barcode');
  const skuCol = col(header, 'sku');
  const noteCol = col(header, 'note');
  if (barcodeCol === -1 || skuCol === -1) return { rows: [], error: 'missing_header' };

  const rows: MappingCsvRow[] = records.slice(1).map((r, idx) => ({
    rowNumber: idx + 2,
    barcode: (r[barcodeCol] ?? '').trim(),
    sku: (r[skuCol] ?? '').trim(),
    note: noteCol === -1 ? null : (r[noteCol]?.trim() ?? null) || null,
  }));
  return { rows };
}

export interface ExistingMapping {
  barcodeNorm: string;
  sku: string;
  note: string | null;
}

export type MappingCsvDiffRow =
  | { status: 'add'; rowNumber: number; barcodeNorm: string; sku: string; note: string | null }
  | {
      status: 'change';
      rowNumber: number;
      barcodeNorm: string;
      sku: string;
      note: string | null;
      previousSku: string;
      previousNote: string | null;
    }
  | { status: 'unchanged'; rowNumber: number; barcodeNorm: string; sku: string; note: string | null }
  | {
      status: 'rejected';
      rowNumber: number;
      barcode: string;
      reason: 'invalid_barcode' | 'missing_sku' | 'location_prefix' | 'duplicate_barcode';
    };

/**
 * Used by both the global and the job mapping import. `mode` is the resolution column of the target
 * ('norm' for the global import). A barcode that appears more than once in a file is rejected as
 * `duplicate_barcode` on every repeat, for adds and changes alike: the first row wins and the
 * preview shows the repeats, rather than the last row silently overriding earlier ones. With 'ean'
 * (a job that treats UPC-A and EAN-13 as one barcode) the other spelling counts as a repeat, and a
 * row whose other spelling is already mapped is rejected the same way.
 */
export function diffMappingCsv(
  rows: MappingCsvRow[],
  existing: ExistingMapping[],
  locationPrefix: string,
  mode: ResolutionMode = 'norm',
): MappingCsvDiffRow[] {
  const existingByNorm = new Map(existing.map((m) => [m.barcodeNorm, m]));
  const keyOf = (norm: string) => resolutionKey(mode, norm, toEan13(norm));
  const existingKeys = new Set(existing.map((m) => keyOf(m.barcodeNorm)));
  /** Resolution keys an earlier accepted row of this file already claimed. */
  const claimedInFile = new Set<string>();

  return rows.map((r): MappingCsvDiffRow => {
    if (r.sku.length === 0) {
      return { status: 'rejected', rowNumber: r.rowNumber, barcode: r.barcode, reason: 'missing_sku' };
    }
    const normalized = normalizeBarcode(r.barcode);
    if (!normalized.ok) {
      return { status: 'rejected', rowNumber: r.rowNumber, barcode: r.barcode, reason: 'invalid_barcode' };
    }
    if (locationPrefix.length > 0 && normalized.norm.startsWith(locationPrefix)) {
      return { status: 'rejected', rowNumber: r.rowNumber, barcode: r.barcode, reason: 'location_prefix' };
    }

    const prior = existingByNorm.get(normalized.norm);
    const key = keyOf(normalized.norm);
    if ((!prior && existingKeys.has(key)) || claimedInFile.has(key)) {
      return { status: 'rejected', rowNumber: r.rowNumber, barcode: r.barcode, reason: 'duplicate_barcode' };
    }
    claimedInFile.add(key);
    if (!prior) {
      return { status: 'add', rowNumber: r.rowNumber, barcodeNorm: normalized.norm, sku: r.sku, note: r.note };
    }
    if (prior.sku !== r.sku || prior.note !== r.note) {
      return {
        status: 'change',
        rowNumber: r.rowNumber,
        barcodeNorm: normalized.norm,
        sku: r.sku,
        note: r.note,
        previousSku: prior.sku,
        previousNote: prior.note,
      };
    }
    return { status: 'unchanged', rowNumber: r.rowNumber, barcodeNorm: normalized.norm, sku: r.sku, note: r.note };
  });
}

// --- SKU reference import ------------------------------------------------------------------

export interface SkuNamePair {
  sku: string;
  name: string;
}

export interface SkuCsvRow {
  rowNumber: number;
  sku: string;
  name: string;
}

export interface SkuCsvParseResult {
  rows: SkuCsvRow[];
  error?: 'missing_header';
}

export function parseSkuCsv(text: string): SkuCsvParseResult {
  const records = parseCsv(text);
  const header = records[0];
  if (!header) return { rows: [], error: 'missing_header' };
  const skuCol = col(header, 'sku');
  const nameCol = col(header, 'name');
  if (skuCol === -1 || nameCol === -1) return { rows: [], error: 'missing_header' };

  const rows: SkuCsvRow[] = records.slice(1).map((r, idx) => ({
    rowNumber: idx + 2,
    sku: (r[skuCol] ?? '').trim(),
    name: (r[nameCol] ?? '').trim(),
  }));
  return { rows };
}

export interface ExistingSkuRef {
  sku: string;
  name: string;
}

export type SkuCsvDiffRow =
  | { status: 'add'; rowNumber: number; sku: string; name: string }
  | { status: 'change'; rowNumber: number; sku: string; name: string; previousName: string }
  | { status: 'unchanged'; rowNumber: number; sku: string; name: string }
  | { status: 'rejected'; rowNumber: number; sku: string; reason: 'missing_sku' | 'missing_name' | 'duplicate_sku' }
  | { status: 'remove'; sku: string; name: string };

/** 'replace' removes the SKUs the file does not have; 'merge' only adds and renames. */
export type SkuImportMode = 'replace' | 'merge';

export function diffSkuCsv(rows: SkuCsvRow[], existing: ExistingSkuRef[], mode: SkuImportMode = 'replace'): SkuCsvDiffRow[] {
  const existingBySku = new Map(existing.map((s) => [s.sku, s]));
  const seen = new Set<string>();
  const diff: SkuCsvDiffRow[] = [];

  for (const r of rows) {
    if (r.sku.length === 0) {
      diff.push({ status: 'rejected', rowNumber: r.rowNumber, sku: r.sku, reason: 'missing_sku' });
      continue;
    }
    if (r.name.length === 0) {
      diff.push({ status: 'rejected', rowNumber: r.rowNumber, sku: r.sku, reason: 'missing_name' });
      continue;
    }
    if (seen.has(r.sku)) {
      diff.push({ status: 'rejected', rowNumber: r.rowNumber, sku: r.sku, reason: 'duplicate_sku' });
      continue;
    }
    seen.add(r.sku);
    const prior = existingBySku.get(r.sku);
    if (!prior) {
      diff.push({ status: 'add', rowNumber: r.rowNumber, sku: r.sku, name: r.name });
    } else if (prior.name !== r.name) {
      diff.push({
        status: 'change',
        rowNumber: r.rowNumber,
        sku: r.sku,
        name: r.name,
        previousName: prior.name,
      });
    } else {
      diff.push({ status: 'unchanged', rowNumber: r.rowNumber, sku: r.sku, name: r.name });
    }
  }

  if (mode === 'merge') return diff;
  for (const s of existing) {
    if (!seen.has(s.sku)) diff.push({ status: 'remove', sku: s.sku, name: s.name });
  }

  return diff;
}
