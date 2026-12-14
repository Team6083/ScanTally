import { describe, expect, it } from 'vitest';
import { frozenLineToSummary } from '../../src/db/jobResultLines';
import type { JobResultLinesTable } from '../../src/db/schema';

const row = (barcodes: unknown, quantity = 7): JobResultLinesTable => ({
  job_id: 'j',
  line_key: 'sku:S',
  line_type: 'sku',
  sku: 'S',
  display_name: 'Name',
  quantity,
  barcodes: JSON.stringify(barcodes),
  unknown_reason: null,
  frozen_at: 't',
  location: null,
});

describe('frozenLineToSummary', () => {
  it('fills defaults for a row frozen before conversion rules (single barcode: the whole line)', () => {
    expect(frozenLineToSummary(row([{ barcode: '123', source: 'global_mapping' }])).barcodes).toEqual([
      { barcode: '123', source: 'global_mapping', ruleId: null, convertedCode: '123', multiplier: 1, effectiveQuantity: 7, warnings: [] },
    ]);
  });

  it('leaves the effective quantity unknown when an old line has several barcodes', () => {
    const { barcodes } = frozenLineToSummary(
      row([
        { barcode: 'a', source: 'job_mapping' },
        { barcode: 'b', source: null },
      ]),
    );
    expect(barcodes.map((b) => b.effectiveQuantity)).toEqual([null, null]);
    expect(barcodes.every((b) => b.ruleId === null && b.multiplier === 1)).toBe(true);
  });

  it('reads a row written with conversion info as is', () => {
    const stored = { barcode: 'am-1', source: 'sku_ref', ruleId: 'r', convertedCode: 'AM1', multiplier: 5, effectiveQuantity: 10, warnings: ['invalid_multiplier'] };
    expect(frozenLineToSummary(row([stored, { ...stored, barcode: 'x' }])).barcodes[0]).toEqual(stored);
  });

  it('keeps a stored null effective quantity', () => {
    expect(frozenLineToSummary(row([{ barcode: 'a', source: null, effectiveQuantity: null }])).barcodes[0]?.effectiveQuantity).toBeNull();
  });
});
