/**
 * Compares two summaries of the same events (before and after a rule change) per raw barcode. Pure, no I/O.
 */

import type { SummaryLine, SummaryLineType } from './aggregation';

export interface BarcodeOutcome {
  convertedCode: string;
  multiplier: number;
  sku: string | null;
  lineType: SummaryLineType;
}

export interface BarcodeChange {
  /** The raw key as scanned. */
  barcode: string;
  before: BarcodeOutcome;
  after: BarcodeOutcome;
}

/** A barcode may sit in several lines (one per location); conversion and resolution do not depend on the location. */
function outcomes(lines: SummaryLine[]): Map<string, BarcodeOutcome> {
  const out = new Map<string, BarcodeOutcome>();
  for (const line of lines) {
    for (const b of line.barcodes) {
      if (!out.has(b.barcode)) out.set(b.barcode, { convertedCode: b.convertedCode, multiplier: b.multiplier, sku: line.sku, lineType: line.lineType });
    }
  }
  return out;
}

const same = (a: BarcodeOutcome, b: BarcodeOutcome) =>
  a.convertedCode === b.convertedCode && a.multiplier === b.multiplier && a.sku === b.sku && a.lineType === b.lineType;

/** Barcodes whose converted code, multiplier or resolved line differs, sorted by barcode. */
export function diffBarcodeOutcomes(before: SummaryLine[], after: SummaryLine[]): BarcodeChange[] {
  const afterByBarcode = outcomes(after);
  const changes: BarcodeChange[] = [];
  for (const [barcode, b] of outcomes(before)) {
    const a = afterByBarcode.get(barcode);
    if (a && !same(a, b)) changes.push({ barcode, before: b, after: a });
  }
  return changes.sort((x, y) => (x.barcode < y.barcode ? -1 : x.barcode > y.barcode ? 1 : 0));
}
