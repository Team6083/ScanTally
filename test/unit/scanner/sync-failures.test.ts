import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPermanentFailure, splitUnits, SyncLoop } from '../../../src/scanner/sync';
import type { SyncCallbacks } from '../../../src/scanner/sync';
import { ApiError } from '../../../src/scanner/api';
import type { Queue } from '../../../src/scanner/lib/queue';
import type { EventResult, QueuedEvent } from '../../../src/scanner/types';

let seq = 0;
function ev(over: Partial<QueuedEvent> = {}): QueuedEvent {
  seq++;
  return {
    id: `e${seq}`,
    token: 'tok',
    kind: 'scan',
    barcode: '1',
    quantity: 1,
    clientScannedAt: '2026-01-01T00:00:00.000Z',
    enqueuedAt: `2026-01-01T00:00:00.${String(seq).padStart(3, '0')}Z`,
    ...over,
  };
}

let store: Map<string, string>;

async function freshQueue(): Promise<Queue> {
  vi.resetModules(); // simulates a page reload: new module state, same localStorage
  const mod = await import('../../../src/scanner/lib/queue');
  return mod.getQueue();
}

function errorResponse(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), { status });
}

interface Harness {
  delivered: string[];
  calls: string[][];
  results: EventResult[];
}

function makeCallbacks(h: Harness): SyncCallbacks & { failed: number[] } {
  const failed: number[] = [];
  return {
    failed,
    onEventResult: (_e, r) => void h.results.push(r),
    onPendingCountChange: () => {},
    onOnlineStateChange: () => {},
    onJobRejected: () => {},
    onFailedCountChange: (n) => void failed.push(n),
    onEventFailed: () => {},
  };
}

/** Stubs fetch; `respond` gets the ids in each request and returns a Response, or throws to simulate a network error. */
function stubFetch(h: Harness, respond: (ids: string[]) => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      const ids = (JSON.parse(init.body).events as { id: string }[]).map((e) => e.id);
      h.calls.push(ids);
      const res = respond(ids);
      if (res.ok) h.delivered.push(...ids);
      return res;
    }),
  );
}

const okResponse = (ids: string[]) =>
  new Response(JSON.stringify({ results: ids.map((id) => ({ id, result: 'inserted' })) }), { status: 200 });

describe('failure classification', () => {
  it('treats 4xx other than 403/404/408/429 as permanent, including 413', () => {
    for (const s of [400, 409, 413, 422]) expect(isPermanentFailure(new ApiError(s, 'x', 'x'))).toBe(true);
    for (const s of [401, 403, 404, 407, 408, 429, 500, 502, 503]) expect(isPermanentFailure(new ApiError(s, 'x', 'x'))).toBe(false);
    expect(isPermanentFailure(new TypeError('Failed to fetch'))).toBe(false);
  });

  it('splits a batch into units without splitting a group', () => {
    const a = ev();
    const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    const b = ev();
    const s = ev({ groupId: 'g' });
    expect(splitUnits([v, s, a, b]).map((u) => u.map((e) => e.id))).toEqual([[v.id, s.id], [a.id], [b.id]]);
  });
});

describe('SyncLoop with permanent and retryable errors', () => {
  let h: Harness;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    h = { delivered: [], calls: [], results: [] };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('parks a poisoned first unit as failed and still delivers later events', async () => {
    const queue = await freshQueue();
    const poison = ev();
    const later = [ev(), ev()];
    await queue.enqueueMany([poison, ...later]);
    stubFetch(h, (ids) => (ids.includes(poison.id) ? errorResponse(400, 'invalid_group') : okResponse(ids)));

    const cb = makeCallbacks(h);
    const loop = new SyncLoop('tok', 'dev', queue, cb);
    loop.start();
    await vi.advanceTimersByTimeAsync(2000);
    loop.stop();

    expect(h.delivered.sort()).toEqual(later.map((e) => e.id).sort());
    expect(await queue.listPending('tok')).toEqual([]);
    const failed = await queue.listFailed('tok');
    expect(failed.map((e) => e.id)).toEqual([poison.id]);
    expect(failed[0]!.failure).toMatchObject({ status: 400, code: 'invalid_group' });
    expect(failed[0]!.failure!.failedAt).toMatch(/^\d{4}-/);
    expect(cb.failed[cb.failed.length - 1]).toBe(1);
  });

  it('keeps a group atomic when isolating: both members fail together, neighbours are delivered', async () => {
    const queue = await freshQueue();
    const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
    const s = ev({ groupId: 'g' });
    const other = ev();
    await queue.enqueueMany([v, s]);
    await queue.enqueue(other);
    stubFetch(h, (ids) => (ids.includes(v.id) ? errorResponse(413, 'payload_too_large') : okResponse(ids)));

    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(2000);
    loop.stop();

    for (const call of h.calls) expect(call.includes(v.id)).toBe(call.includes(s.id));
    expect(h.delivered).toEqual([other.id]);
    expect((await queue.listFailed('tok')).map((e) => e.id).sort()).toEqual([v.id, s.id].sort());
  });

  it('keeps events and backs off on 5xx, 429 and network errors', async () => {
    const queue = await freshQueue();
    const e1 = ev();
    await queue.enqueue(e1);
    const statuses = [500, 429, 'network', 'ok'] as const;
    let i = 0;
    stubFetch(h, (ids) => {
      const next = statuses[Math.min(i++, statuses.length - 1)]!;
      if (next === 'network') throw new TypeError('Failed to fetch');
      return next === 'ok' ? okResponse(ids) : errorResponse(next, 'x');
    });

    const online: boolean[] = [];
    const cb = makeCallbacks(h);
    cb.onOnlineStateChange = (o) => void online.push(o);
    const loop = new SyncLoop('tok', 'dev', queue, cb);
    loop.start();

    await vi.advanceTimersByTimeAsync(10);
    expect(h.calls).toHaveLength(1); // 500
    expect(await queue.listPending('tok')).toHaveLength(1);
    expect(await queue.listFailed('tok')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1000); // before the 2s backoff elapses
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500); // 2s backoff -> 429
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4100); // 4s backoff -> network error
    expect(h.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(8100); // 8s backoff -> success
    loop.stop();

    expect(h.delivered).toEqual([e1.id]);
    expect(await queue.listFailed('tok')).toHaveLength(0);
    expect(online).toContain(false);
    expect(online[online.length - 1]).toBe(true);
  });

  it('does not lose events when a retryable error hits mid-isolation', async () => {
    const queue = await freshQueue();
    const a = ev();
    const b = ev();
    const c = ev();
    await queue.enqueueMany([a, b, c]);
    let n = 0;
    stubFetch(h, (ids) => {
      n++;
      if (ids.length > 1) return errorResponse(400, 'validation_error');
      if (ids[0] === b.id && n < 5) return errorResponse(503, 'x');
      return ids[0] === a.id ? errorResponse(400, 'invalid_group') : okResponse(ids);
    });
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(60000);
    loop.stop();

    expect((await queue.listFailed('tok')).map((e) => e.id)).toEqual([a.id]);
    expect(h.delivered.sort()).toEqual([b.id, c.id].sort());
    expect(await queue.listPending('tok')).toEqual([]);
  });

  it('treats 401/407 as retryable: events stay queued and nothing is parked', async () => {
    const queue = await freshQueue();
    await queue.enqueueMany([ev(), ev()]);
    stubFetch(h, () => errorResponse(407, 'proxy_auth'));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(3000);
    loop.stop();
    expect(await queue.listFailed('tok')).toEqual([]);
    expect(await queue.listPending('tok')).toHaveLength(2);
    expect(h.calls.length).toBeLessThanOrEqual(3); // backing off, not hot
  });

  it('does not park the queue when every unit fails the same way (WAF-style 400 for everything)', async () => {
    const queue = await freshQueue();
    await queue.enqueueMany([ev(), ev(), ev()]);
    stubFetch(h, () => errorResponse(400, 'waf_block'));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(20000);
    loop.stop();
    expect(await queue.listFailed('tok')).toEqual([]);
    expect(await queue.listPending('tok')).toHaveLength(3);
    // each tick costs 1 batch + 3 unit probes; backoff keeps the number of ticks small
    expect(h.calls.length).toBeLessThanOrEqual(4 * 6);
  });

  it('parks at most one lone unit until something succeeds again', async () => {
    const queue = await freshQueue();
    await queue.enqueueMany([ev(), ev()]);
    stubFetch(h, () => errorResponse(400, 'waf_block'));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    // 2 units, same error everywhere -> not parked at all
    expect(await queue.countFailed('tok')).toBe(0);
    loop.stop();

    // lone unit: parked once, the next lone unit is held back
    const q2 = await freshQueue();
    const lone = ev({ token: 'tok2' });
    const lone2 = ev({ token: 'tok2', enqueuedAt: '2026-01-01T00:00:01.000Z' });
    await q2.enqueue(lone);
    h = { delivered: [], calls: [], results: [] };
    stubFetch(h, () => errorResponse(400, 'invalid_group'));
    const l2 = new SyncLoop('tok2', 'dev', q2, makeCallbacks(h));
    l2.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(await q2.countFailed('tok2')).toBe(1);
    await q2.enqueue(lone2);
    l2.notifyNewItem();
    await vi.advanceTimersByTimeAsync(5000);
    l2.stop();
    expect(await q2.countFailed('tok2')).toBe(1);
    expect(await q2.countPending('tok2')).toBe(1);
  });

  it('persists failed events across a reload and retries them', async () => {
    let queue = await freshQueue();
    const poison = ev();
    await queue.enqueue(poison);
    stubFetch(h, () => errorResponse(400, 'incomplete_group'));
    let loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(500);
    loop.stop();
    expect(await queue.countFailed('tok')).toBe(1);

    queue = await freshQueue(); // reload
    expect(await queue.listPending('tok')).toEqual([]);
    const failed = await queue.listFailed('tok');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.failure?.code).toBe('incomplete_group');
    expect(await queue.listFailed('other-token')).toEqual([]);

    h = { delivered: [], calls: [], results: [] };
    stubFetch(h, okResponse);
    const cb = makeCallbacks(h);
    loop = new SyncLoop('tok', 'dev', queue, cb);
    loop.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.calls).toHaveLength(0); // failed events are not resent on their own

    expect(await loop.retryFailed()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    loop.stop();
    expect(h.delivered).toEqual([poison.id]);
    expect(await queue.countFailed('tok')).toBe(0);
    expect(cb.failed[cb.failed.length - 1]).toBe(0);
  });
});
