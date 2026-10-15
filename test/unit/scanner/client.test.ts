import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEventsBody } from '../../../src/scanner/api';
import { BATCH_SIZE, buildBatch } from '../../../src/scanner/sync';
import { getQueue } from '../../../src/scanner/lib/queue';
import type { QueuedEvent } from '../../../src/scanner/types';

let seq = 0;
function ev(over: Partial<QueuedEvent> & Pick<QueuedEvent, 'kind'>): QueuedEvent {
  seq++;
  return {
    id: `id-${seq}`,
    token: 'tok',
    clientScannedAt: '2026-01-01T00:00:00.000Z',
    enqueuedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as QueuedEvent;
}

describe('buildEventsBody', () => {
  it('sends groupId and every other wire field', () => {
    const e = ev({ kind: 'void', voidsEventId: 'target', groupId: 'g1' });
    const body = buildEventsBody('tok', 'dev', [e]);
    expect(body.token).toBe('tok');
    expect(body.deviceId).toBe('dev');
    expect(JSON.parse(JSON.stringify(body)).events[0]).toEqual({
      id: e.id,
      kind: 'void',
      voidsEventId: 'target',
      groupId: 'g1',
      clientScannedAt: e.clientScannedAt,
    });
  });
});

describe('buildBatch', () => {
  it('puts the void before the replacement scan even when queued scan-first', () => {
    const scan = ev({ kind: 'scan', barcode: '1', groupId: 'g' });
    const voidEv = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    expect(buildBatch([scan, voidEv]).map((e) => e.kind)).toEqual(['void', 'scan']);
  });

  it('pulls in a group member that is queued later, keeping the group together', () => {
    const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    const other = ev({ kind: 'scan', barcode: '2' });
    const s = ev({ kind: 'scan', barcode: '1', groupId: 'g' });
    expect(buildBatch([v, other, s]).map((e) => e.id)).toEqual([v.id, s.id, other.id]);
  });

  it('defers a group that does not fit the batch instead of splitting it', () => {
    const plain = Array.from({ length: BATCH_SIZE - 1 }, () => ev({ kind: 'scan', barcode: '1' }));
    const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    const s = ev({ kind: 'scan', barcode: '1', groupId: 'g' });
    const batch = buildBatch([...plain, v, s]);
    expect(batch).toHaveLength(BATCH_SIZE - 1);
    expect(batch.some((e) => e.groupId)).toBe(false);
  });

  it('still sends a lone group first in the queue even when over the batch size', () => {
    const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    const s = ev({ kind: 'scan', barcode: '1', groupId: 'g' });
    expect(buildBatch([v, s])).toHaveLength(2);
  });
});

describe('enqueueMany (localStorage fallback)', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('persists both items in one write and replaces items with the same id', async () => {
    const queue = await getQueue(); // no indexedDB in node -> localStorage queue
    const setItem = vi.spyOn(localStorage, 'setItem');
    const a = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g', enqueuedAt: '2026-01-01T00:00:00.001Z' });
    const b = ev({ kind: 'scan', barcode: '1', groupId: 'g', enqueuedAt: '2026-01-01T00:00:00.001Z' });
    await queue.enqueueMany([a, b]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect((await queue.listPending('tok')).map((e) => e.id).sort()).toEqual([a.id, b.id].sort());

    await queue.enqueueMany([{ ...b, quantity: 9 }]);
    const pending = await queue.listPending('tok');
    expect(pending).toHaveLength(2);
    expect(pending.find((e) => e.id === b.id)?.quantity).toBe(9);
  });
});
