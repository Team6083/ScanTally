import { describe, expect, it } from 'vitest';
import { KnownScans, parseLocationCode, scanKey } from '../../../src/scanner/switches';
import { buildEventsBody } from '../../../src/scanner/api';
import { applyEventResult } from '../../../src/scanner/recent';
import type { LocalRecentEntry } from '../../../src/scanner/recent';
import type { QueuedEvent } from '../../../src/scanner/types';

describe('parseLocationCode', () => {
  it('recognises the prefix case-sensitively on the normalized barcode', () => {
    expect(parseLocationCode('LOC-A01', 'LOC-')).toBe('LOC-A01');
    expect(parseLocationCode(' ​LOC-A01\r', 'LOC-')).toBe('LOC-A01');
    expect(parseLocationCode('loc-a01', 'LOC-')).toBeNull();
    expect(parseLocationCode('4710088410610', 'LOC-')).toBeNull();
  });

  it('never matches with an empty prefix or an empty scan', () => {
    expect(parseLocationCode('LOC-A01', '')).toBeNull();
    expect(parseLocationCode('   ', 'LOC-')).toBeNull();
  });
});

describe('scanKey', () => {
  it('uses the EAN-13 spelling when normalization is on', () => {
    expect(scanKey('012345678905', false)).toBe('012345678905');
    expect(scanKey('012345678905', true)).toBe('0012345678905');
    expect(scanKey('', true)).toBeNull();
  });
});

describe('KnownScans', () => {
  it('keeps a key known until every scan of it is gone', () => {
    const known = new KnownScans();
    known.add('a', 'K');
    known.add('b', 'K');
    expect(known.has('K')).toBe(true);
    known.remove('a');
    expect(known.has('K')).toBe(true);
    known.remove('b');
    expect(known.has('K')).toBe(false);
    expect(known.has('other')).toBe(false);
  });
});

describe('wire format and results', () => {
  it('sends the location of a queued scan', () => {
    const e: QueuedEvent = { id: 'x', token: 't', kind: 'scan', barcode: '1', location: 'LOC-A', clientScannedAt: 'c', enqueuedAt: 'c' };
    expect(buildEventsBody('t', 'd', [e]).events[0]?.location).toBe('LOC-A');
  });

  it('records the server duplicate verdict on the recent entry', () => {
    const entry: LocalRecentEntry = { id: 'x', kind: 'scan', barcode: '1', quantity: 1, clientScannedAt: 'c', status: 'queued', resolution: null, skuTotal: null, voided: false };
    const event: QueuedEvent = { id: 'x', token: 't', kind: 'scan', barcode: '1', clientScannedAt: 'c', enqueuedAt: 'c' };
    applyEventResult(new Map([['x', entry]]), event, { id: 'x', result: 'inserted', alreadyScanned: true });
    expect(entry.alreadyScanned).toBe(true);
  });
});
