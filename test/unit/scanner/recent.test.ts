import { describe, expect, it } from 'vitest';
import { applyEventResult, countedQuantity, findLastUndoableScan, isLastScanNotRecorded, markRequeued, resolveUndoTarget } from '../../../src/scanner/recent';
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

  it('returns null when the newest scan failed: no fallback to an older scan (Undo and Edit qty share this)', () => {
    const prev = entry();
    const failed = entry({ status: 'failed' });
    expect(findLastUndoableScan(mapOf(prev, failed).values())).toBeNull();
    expect(isLastScanNotRecorded(mapOf(prev, failed).values())).toBe(true);
  });

  it('returns null when the newest scan was rejected', () => {
    const prev = entry();
    const rejected = entry({ status: 'rejected' });
    expect(findLastUndoableScan(mapOf(prev, rejected).values())).toBeNull();
    expect(isLastScanNotRecorded(mapOf(prev, rejected).values())).toBe(true);
  });

  it('ignores a failed older scan when the newest scan is live', () => {
    const failed = entry({ status: 'failed' });
    const newest = entry();
    expect(findLastUndoableScan(mapOf(failed, newest).values())).toBe(newest);
    expect(isLastScanNotRecorded(mapOf(failed, newest).values())).toBe(false);
  });

  it('goes to the previous live scan when the newest scan is voided', () => {
    const prev = entry();
    const voided = entry({ voided: true });
    expect(findLastUndoableScan(mapOf(prev, voided).values())).toBe(prev);
    expect(isLastScanNotRecorded(mapOf(prev, voided).values())).toBe(false);
  });

  it('resumes normal behaviour once a new scan follows a not-recorded one', () => {
    const failed = entry({ status: 'failed' });
    const next = entry();
    expect(findLastUndoableScan(mapOf(failed, next).values())).toBe(next);
  });

  it('does not treat a newer void entry as the newest scan', () => {
    const scan = entry();
    const v = entry({ kind: 'void', status: 'failed' });
    expect(findLastUndoableScan(mapOf(scan, v).values())).toBe(scan);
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

describe('resolveUndoTarget (commit-time check of the entry captured when Undo / Edit qty opened)', () => {
  it('returns the captured entry even when a newer scan has arrived since', () => {
    const seen = entry();
    const newer = entry();
    expect(resolveUndoTarget(mapOf(seen, newer), seen.id)).toBe(seen);
  });

  it('returns null, never another scan, once the captured entry was voided', () => {
    const prev = entry();
    const seen = entry({ voided: true });
    expect(resolveUndoTarget(mapOf(prev, seen), seen.id)).toBeNull();
  });

  it('returns null when the captured entry was rejected, failed, trimmed away or never captured', () => {
    const prev = entry();
    const rejected = entry({ status: 'rejected' });
    const failed = entry({ status: 'failed' });
    const m = mapOf(prev, rejected, failed);
    expect(resolveUndoTarget(m, rejected.id)).toBeNull();
    expect(resolveUndoTarget(m, failed.id)).toBeNull();
    expect(resolveUndoTarget(m, 'gone')).toBeNull();
    expect(resolveUndoTarget(m, null)).toBeNull();
  });
});

describe('markRequeued', () => {
  it('turns failed entries back into queued so Undo / Edit qty can target them again', () => {
    const prev = entry();
    const parked = entry({ status: 'failed' });
    const m = mapOf(prev, parked);
    expect(findLastUndoableScan(m.values())).toBeNull();
    markRequeued(m, [parked.id, 'unknown-id']);
    expect(parked.status).toBe('queued');
    expect(findLastUndoableScan(m.values())).toBe(parked);
  });

  it('leaves entries that are not failed alone', () => {
    const done = entry({ status: 'inserted' });
    markRequeued(mapOf(done), [done.id]);
    expect(done.status).toBe('inserted');
  });
});

describe('effective quantity', () => {
  const scanEvent: QueuedEvent = { id: 's1', token: 't', kind: 'scan', barcode: 'AM-1#QTY5', quantity: 3, clientScannedAt: 'c', enqueuedAt: 'e' };

  it('keeps what the server counted on the entry', () => {
    const e = entry({ id: 's1', status: 'queued', quantity: 3 });
    applyEventResult(mapOf(e), scanEvent, { id: 's1', result: 'inserted', effectiveQuantity: 15 });
    expect(e.effectiveQuantity).toBe(15);
  });

  it('clears it when the server gave none (rejected)', () => {
    const e = entry({ id: 's1', quantity: 3, effectiveQuantity: 15 });
    applyEventResult(mapOf(e), scanEvent, { id: 's1', result: 'rejected', reason: 'x' });
    expect(e.effectiveQuantity).toBeNull();
  });

  it('countedQuantity falls back to the entered quantity, then 1', () => {
    expect(countedQuantity({ quantity: 3, effectiveQuantity: 15 })).toBe(15);
    expect(countedQuantity({ quantity: 3, effectiveQuantity: null })).toBe(3);
    expect(countedQuantity({ quantity: null })).toBe(1);
  });
});
