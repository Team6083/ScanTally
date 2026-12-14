import { describe, expect, it } from 'vitest';
import type { SummaryLine } from '../../src/domain/aggregation';
import { diffBarcodeOutcomes } from '../../src/domain/impact';

const line = (sku: string | null, barcodes: Array<[string, string, number]>, lineType: SummaryLine['lineType'] = sku ? 'sku' : 'unknown'): SummaryLine => ({
  lineKey: `k:${sku}`,
  lineType,
  location: null,
  sku,
  quantity: 1,
  unknownReason: sku ? null : 'unmapped',
  barcodes: barcodes.map(([barcode, convertedCode, multiplier]) => ({
    barcode,
    convertedCode,
    multiplier,
    source: null,
    ruleId: null,
    effectiveQuantity: 1,
    warnings: [],
  })),
});

describe('diffBarcodeOutcomes', () => {
  it('reports nothing when every outcome is the same', () => {
    const lines = [line('A', [['a', 'a', 1]])];
    expect(diffBarcodeOutcomes(lines, lines)).toEqual([]);
  });

  it('reports a changed converted code, multiplier or resolved line, sorted by barcode', () => {
    const before = [line('A', [['b', 'b', 1], ['c', 'c', 1]]), line(null, [['a', 'a', 1], ['d', 'd', 1]])];
    const after = [line('A', [['b', 'b', 2], ['c', 'c', 1]]), line('X', [['a', 'a', 1]]), line(null, [['d', 'D', 1]])];
    expect(diffBarcodeOutcomes(before, after).map((c) => [c.barcode, c.before.sku, c.after.sku, c.after.convertedCode, c.after.multiplier])).toEqual([
      ['a', null, 'X', 'a', 1],
      ['b', 'A', 'A', 'b', 2],
      ['d', null, null, 'D', 1],
    ]);
  });

  it('counts a barcode once even when it sits in several location lines', () => {
    const before = [line('A', [['a', 'a', 1]]), { ...line('A', [['a', 'a', 1]]), location: 'LOC-2' }];
    const after = [line('B', [['a', 'a', 1]]), { ...line('B', [['a', 'a', 1]]), location: 'LOC-2' }];
    expect(diffBarcodeOutcomes(before, after)).toHaveLength(1);
  });
});
