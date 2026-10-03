import { describe, expect, it } from 'vitest';
import { buildSummary, eventCounts, type AggregationEvent } from '../../src/domain/aggregation';
import type { BarcodeResolution } from '../../src/domain/resolution';

function resolverFromMap(map: Record<string, BarcodeResolution>) {
  return (key: string): BarcodeResolution => map[key] ?? { kind: 'unknown', reason: 'unmapped' };
}

function scan(partial: Partial<AggregationEvent> & Pick<AggregationEvent, 'id' | 'key'>): AggregationEvent {
  return {
    kind: 'scan',
    quantity: 1,
    voidsEventId: null,
    late: false,
    lateDecision: null,
    ...partial,
  };
}

describe('eventCounts', () => {
  it('counts a non-late event', () => {
    expect(eventCounts({ late: false, lateDecision: null })).toBe(true);
  });
  it('does not count a late, undecided event', () => {
    expect(eventCounts({ late: true, lateDecision: null })).toBe(false);
  });
  it('does not count a late, rejected event', () => {
    expect(eventCounts({ late: true, lateDecision: 'rejected' })).toBe(false);
  });
  it('counts a late, accepted event', () => {
    expect(eventCounts({ late: true, lateDecision: 'accepted' })).toBe(true);
  });
});

describe('buildSummary', () => {
  const resolve = resolverFromMap({
    'sku-key': { kind: 'resolved', sku: 'SKU-1', mappingNote: null, source: 'global_mapping' },
    'other-key': { kind: 'resolved', sku: 'SKU-1', mappingNote: null, source: 'job_mapping' },
  });

  it('groups scans by resolved sku and lists contributing keys', () => {
    const lines = buildSummary(
      [scan({ id: 'e1', key: 'sku-key' }), scan({ id: 'e2', key: 'sku-key', quantity: 2 }), scan({ id: 'e3', key: 'other-key' })],
      resolve,
    );
    expect(lines).toEqual([
      {
        lineKey: 'sku:SKU-1',
        lineType: 'sku',
        sku: 'SKU-1',
        quantity: 4,
        barcodes: [
          { barcode: 'other-key', source: 'job_mapping' },
          { barcode: 'sku-key', source: 'global_mapping' },
        ],
        unknownReason: null,
      },
    ]);
  });

  it('groups unknown barcodes by key with a reason', () => {
    const lines = buildSummary([scan({ id: 'e1', key: 'mystery' })], resolve);
    expect(lines).toEqual([
      {
        lineKey: 'unknown:mystery',
        lineType: 'unknown',
        sku: null,
        quantity: 1,
        barcodes: [{ barcode: 'mystery', source: null }],
        unknownReason: 'unmapped',
      },
    ]);
  });

  it('excludes voided scans from the total', () => {
    const lines = buildSummary(
      [
        scan({ id: 'e1', key: 'sku-key' }),
        scan({ id: 'e2', kind: 'void', key: 'sku-key', quantity: null, voidsEventId: 'e1' }),
      ],
      resolve,
    );
    expect(lines).toEqual([]);
  });

  it('ignores late events that are not yet accepted', () => {
    const lines = buildSummary([scan({ id: 'e1', key: 'sku-key', late: true })], resolve);
    expect(lines).toEqual([]);
  });

  it('includes late events once accepted', () => {
    const lines = buildSummary(
      [scan({ id: 'e1', key: 'sku-key', late: true, lateDecision: 'accepted' })],
      resolve,
    );
    expect(lines[0]?.quantity).toBe(1);
  });

  it('a late void does not take effect until accepted', () => {
    const lines = buildSummary(
      [
        scan({ id: 'e1', key: 'sku-key' }),
        scan({ id: 'e2', kind: 'void', key: 'sku-key', quantity: null, voidsEventId: 'e1', late: true }),
      ],
      resolve,
    );
    expect(lines[0]?.quantity).toBe(1);
  });

  it('applies signed correction quantities', () => {
    const lines = buildSummary(
      [scan({ id: 'e1', key: 'sku-key', quantity: 5 }), scan({ id: 'e2', kind: 'correction', key: 'sku-key', quantity: -2 })],
      resolve,
    );
    expect(lines[0]?.quantity).toBe(3);
  });
});
