import { describe, expect, it } from 'vitest';
import { applyEventResult, findLastUndoableScan } from '../../../src/scanner/recent';
import type { LocalRecentEntry } from '../../../src/scanner/recent';
import type { QueuedEvent } from '../../../src/scanner/types';

let n = 0;
function entry(over: Partial<LocalRecentEntry> = {}): LocalRecentEntry {
  n++;
  return {
    id: `r${n}`,
    kind: 'scan',
    barcode: '1',
    quantity: 1,
    clientScannedAt: `2026-01-01T00:00:00.${String(n).padStart(3, '0')}Z`,
    status: 'inserted',
    resolution: null,
    skuTotal: null,
    voided: false,
    ...over,
  };
}

function mapOf(...entries: LocalRecentEntry[]): Map<string, LocalRecentEntry> {
  return new Map(entries.map((e) => [e.id, e]));
}

describe('findLastUndoableScan', () => {
  it('picks the newest live scan', () => {
    const a = entry();
    const b = entry();
    expect(findLastUndoableScan(mapOf(a, b).values())).toBe(b);
  });

  it('skips a failed newest scan and targets the previous one (Undo and Edit qty share this)', () => {
    const prev = entry();
    const failed = entry({ status: 'failed' });
    expect(findLastUndoableScan(mapOf(prev, failed).values())).toBe(prev);
  });

  it('skips a rejected newest scan', () => {
    const prev = entry();
    const rejected = entry({ status: 'rejected' });
    expect(findLastUndoableScan(mapOf(prev, rejected).values())).toBe(prev);
  });

  it('still targets a scan that is queued (not yet synced), so its void is queued after it', () => {
    const prev = entry();
    const queued = entry({ status: 'queued' });
    expect(findLastUndoableScan(mapOf(prev, queued).values())).toBe(queued);
  });

  it('returns null when every scan is failed, rejected, voided or a void', () => {
    const entries = [entry({ status: 'failed' }), entry({ status: 'rejected' }), entry({ voided: true }), entry({ kind: 'void' })];
    expect(findLastUndoableScan(mapOf(...entries).values())).toBeNull();
    expect(findLastUndoableScan(new Map<string, LocalRecentEntry>().values())).toBeNull();
  });
});

describe('applyEventResult', () => {
  const voidEvent = (target: string): QueuedEvent => ({
    id: 'v1',
    token: 't',
    kind: 'void',
    voidsEventId: target,
    clientScannedAt: '2026-01-01T00:00:00.000Z',
    enqueuedAt: '2026-01-01T00:00:00.000Z',
  });

  it('removes the strike-through when a void is rejected', () => {
    const target = entry({ voided: true });
    const v = entry({ id: 'v1', kind: 'void', status: 'queued' });
    const map = mapOf(target, v);
    applyEventResult(map, voidEvent(target.id), { id: 'v1', result: 'rejected', reason: 'void_target_not_found' });
    expect(target.voided).toBe(false);
    expect(v.status).toBe('rejected');
  });

  it('restores the strike-through when a previously rejected/parked void is delivered on retry', () => {
    const target = entry({ voided: false });
    const v = entry({ id: 'v1', kind: 'void', status: 'failed' });
    const map = mapOf(target, v);
    applyEventResult(map, voidEvent(target.id), { id: 'v1', result: 'inserted' });
    expect(target.voided).toBe(true);
    expect(v.status).toBe('inserted');
  });

  it('also restores it for a duplicate void result', () => {
    const target = entry({ voided: false });
    const map = mapOf(target);
    applyEventResult(map, voidEvent(target.id), { id: 'v1', result: 'duplicate' });
    expect(target.voided).toBe(true);
  });
});
