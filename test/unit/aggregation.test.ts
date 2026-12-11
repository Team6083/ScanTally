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
        location: null,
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
        location: null,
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

describe('buildSummary with SKU resolution off', () => {
  const neverResolve = () => {
    throw new Error('resolver must not be consulted');
  };

  it('makes every barcode its own line without consulting the resolver', () => {
    const lines = buildSummary(
      [scan({ id: 'e1', key: 'B' }), scan({ id: 'e2', key: 'A' }), scan({ id: 'e3', key: 'B', quantity: 2 })],
      neverResolve,
      { skuResolution: false },
    );
    expect(lines).toEqual([
      { lineKey: 'barcode:A', lineType: 'barcode', location: null, sku: null, quantity: 1, barcodes: [{ barcode: 'A', source: null }], unknownReason: null },
      { lineKey: 'barcode:B', lineType: 'barcode', location: null, sku: null, quantity: 3, barcodes: [{ barcode: 'B', source: null }], unknownReason: null },
    ]);
  });
});

describe('buildSummary with location switching', () => {
  const resolve = resolverFromMap({
    a: { kind: 'resolved', sku: 'SKU-1', mappingNote: null, source: 'sku_ref' },
    b: { kind: 'resolved', sku: 'SKU-1', mappingNote: null, source: 'sku_ref' },
  });

  it('groups by location x base line key and sorts by location then key', () => {
    const lines = buildSummary(
      [
        scan({ id: '1', key: 'a', location: 'LOC-B' }),
        scan({ id: '2', key: 'b', location: 'LOC-A' }),
        scan({ id: '3', key: 'a', location: 'LOC-A', quantity: 4 }),
        scan({ id: '4', key: 'zz', location: 'LOC-A' }),
      ],
      resolve,
      { locationSwitching: true },
    );
    expect(lines.map((l) => [l.lineKey, l.location, l.quantity])).toEqual([
      ['loc:LOC-A|sku:SKU-1', 'LOC-A', 5],
      ['loc:LOC-A|unknown:zz', 'LOC-A', 1],
      ['loc:LOC-B|sku:SKU-1', 'LOC-B', 1],
    ]);
  });

  it('url-encodes the location inside the line key', () => {
    const lines = buildSummary([scan({ id: '1', key: 'a', location: 'LOC-A|1 x' })], resolve, { locationSwitching: true });
    expect(lines[0]?.lineKey).toBe('loc:LOC-A%7C1%20x|sku:SKU-1');
    expect(lines[0]?.location).toBe('LOC-A|1 x');
  });

  it('combines with barcode lines', () => {
    const lines = buildSummary([scan({ id: '1', key: 'X', location: 'LOC-1' })], resolve, { skuResolution: false, locationSwitching: true });
    expect(lines[0]).toMatchObject({ lineKey: 'loc:LOC-1|barcode:X', lineType: 'barcode', location: 'LOC-1' });
  });

  it('keeps the old keys and a null location when switching is off', () => {
    const lines = buildSummary([scan({ id: '1', key: 'a', location: 'LOC-A' })], resolve);
    expect(lines[0]).toMatchObject({ lineKey: 'sku:SKU-1', location: null });
  });
});
