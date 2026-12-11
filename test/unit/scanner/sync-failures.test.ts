import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyFailure, splitUnits, SyncLoop } from '../../../src/scanner/sync';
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
  it('classifies by status code', () => {
    for (const s of [400, 413, 422]) expect(classifyFailure(new ApiError(s, 'x', 'x'))).toBe('definitive');
    for (const s of [405, 409, 410, 414, 415, 431]) expect(classifyFailure(new ApiError(s, 'x', 'x'))).toBe('ambiguous');
    for (const s of [401, 403, 404, 407, 408, 429, 500, 502, 503]) {
      expect(classifyFailure(new ApiError(s, 'x', 'x'))).toBe('retryable');
    }
    expect(classifyFailure(new TypeError('Failed to fetch'))).toBe('retryable');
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
      if (ids.length > 1) return errorResponse(400, 'invalid_request');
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

  async function runLoop(queue: Queue, ms: number, token = 'tok'): Promise<SyncLoop> {
    const loop = new SyncLoop(token, 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(ms);
    return loop;
  }

  for (const status of [400, 413, 422]) {
    it(`parks a tail poison with ${status} immediately, with no sibling success`, async () => {
      const queue = await freshQueue();
      const poison = ev();
      await queue.enqueue(poison);
      stubFetch(h, () => errorResponse(status, 'bad'));
      const loop = await runLoop(queue, 300);
      loop.stop();
      expect((await queue.listFailed('tok')).map((e) => e.id)).toEqual([poison.id]);
      expect(await queue.listPending('tok')).toEqual([]);
    });
  }

  it('parks every unit when every single unit comes back definitive', async () => {
    const queue = await freshQueue();
    await queue.enqueueMany([ev(), ev(), ev()]);
    stubFetch(h, () => errorResponse(400, 'bad'));
    const loop = await runLoop(queue, 500);
    loop.stop();
    expect(await queue.countFailed('tok')).toBe(3);
    expect(await queue.countPending('tok')).toBe(0);
  });

  for (const status of [401, 407, 408, 429, 500, 503]) {
    it(`never parks on ${status}, even after many retries`, async () => {
      const queue = await freshQueue();
      await queue.enqueueMany([ev(), ev()]);
      stubFetch(h, () => errorResponse(status, 'x'));
      const loop = await runLoop(queue, 120000);
      loop.stop();
      expect(h.calls.length).toBeGreaterThan(3);
      expect(await queue.countFailed('tok')).toBe(0);
      expect(await queue.countPending('tok')).toBe(2);
    });
  }

  it('parks an ambiguous 4xx (409) only on the 3rd consecutive solo failure', async () => {
    const queue = await freshQueue();
    const e1 = ev();
    await queue.enqueue(e1);
    stubFetch(h, () => errorResponse(409, 'conflict'));
    const loop = await runLoop(queue, 10); // failure 1
    expect(h.calls).toHaveLength(1);
    expect(await queue.countFailed('tok')).toBe(0);
    await vi.advanceTimersByTimeAsync(2100); // backoff -> failure 2
    expect(h.calls).toHaveLength(2);
    expect(await queue.countFailed('tok')).toBe(0);
    await vi.advanceTimersByTimeAsync(4100); // failure 3 -> parked
    expect(h.calls).toHaveLength(3);
    expect(await queue.countFailed('tok')).toBe(1);
    await vi.advanceTimersByTimeAsync(60000);
    loop.stop();
    expect(h.calls).toHaveLength(3);
  });

  it('parks an ambiguous 4xx immediately when a sibling unit succeeds', async () => {
    const queue = await freshQueue();
    const bad = ev();
    const good = ev();
    await queue.enqueueMany([bad, good]);
    stubFetch(h, (ids) => (ids.includes(bad.id) ? errorResponse(409, 'conflict') : okResponse(ids)));
    const loop = await runLoop(queue, 500);
    loop.stop();
    expect(h.delivered).toEqual([good.id]);
    expect((await queue.listFailed('tok')).map((e) => e.id)).toEqual([bad.id]);
  });

  it('a sibling success after earlier strikes parks the ambiguous unit at once', async () => {
    const queue = await freshQueue();
    const a = ev();
    await queue.enqueue(a);
    stubFetch(h, () => errorResponse(409, 'conflict'));
    const loop = await runLoop(queue, 10); // strike 1
    await vi.advanceTimersByTimeAsync(2100); // strike 2
    expect(h.calls).toHaveLength(2);
    // The server recovers for a different unit that is not parked with `a` (a group-less event
    // queued first would be sent together with `a`, so use a fresh loop sharing the same queue state).
    loop.stop();
    const b = ev({ token: 'tok', enqueuedAt: '2000-01-01T00:00:00.000Z' });
    await queue.enqueue(b); // sorts before `a`
    stubFetch(h, (ids) => (ids.length === 1 && ids[0] === b.id ? okResponse(ids) : errorResponse(409, 'conflict')));
    const loop2 = await runLoop(queue, 10); // batch [b, a] -> isolation: b ok => a parked by sibling
    loop2.stop();
    expect(h.delivered).toEqual([b.id]);
    // strikes are per loop instance and cleared on success, so nothing is parked by stale counts
    expect(await queue.countFailed('tok')).toBe(1);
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
  describe('200 responses with per-event results', () => {
    const resultsResponse = (results: EventResult[]) => new Response(JSON.stringify({ results }), { status: 200 });

    it('parks a rejected event instead of dropping it, and removes inserted and duplicate ones', async () => {
      const queue = await freshQueue();
      const bad = ev();
      const dup = ev();
      const good = ev();
      await queue.enqueueMany([bad, dup, good]);
      stubFetch(h, () =>
        resultsResponse([
          { id: bad.id, result: 'rejected', reason: 'invalid_quantity' },
          { id: dup.id, result: 'duplicate' },
          { id: good.id, result: 'inserted' },
        ]),
      );

      const failedEvents: string[] = [];
      const cb = makeCallbacks(h);
      cb.onEventFailed = (e) => void failedEvents.push(e.id);
      const loop = new SyncLoop('tok', 'dev', queue, cb);
      loop.start();
      await vi.advanceTimersByTimeAsync(2000);
      loop.stop();

      expect(h.calls).toHaveLength(1); // no resend of the parked event
      expect(await queue.listPending('tok')).toEqual([]);
      const failed = await queue.listFailed('tok');
      expect(failed.map((e) => e.id)).toEqual([bad.id]);
      expect(failed[0]!.failure).toMatchObject({ status: 200, code: 'rejected', message: 'invalid_quantity' });
      expect(failedEvents).toEqual([bad.id]);
      expect(cb.failed[cb.failed.length - 1]).toBe(1);
      expect(h.results.map((r) => r.result)).toEqual(['rejected', 'duplicate', 'inserted']);
    });

    it('parks every member of a rejected group in one write, with the root reason', async () => {
      const queue = await freshQueue();
      const v = ev({ kind: 'void', voidsEventId: 'x', groupId: 'g' });
      const s = ev({ groupId: 'g' });
      await queue.enqueueMany([v, s]);
      const markFailed = vi.spyOn(queue, 'markFailed');
      stubFetch(h, () =>
        resultsResponse([
          { id: v.id, result: 'rejected', reason: 'void_target_not_found' },
          { id: s.id, result: 'rejected', reason: 'group_rejected' },
        ]),
      );

      const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
      loop.start();
      await vi.advanceTimersByTimeAsync(2000);
      loop.stop();

      const failed = await queue.listFailed('tok');
      expect(failed.map((e) => e.id).sort()).toEqual([v.id, s.id].sort());
      expect(failed.map((e) => e.failure!.message)).toEqual(['void_target_not_found', 'void_target_not_found']);
      expect(markFailed).toHaveBeenCalledTimes(1);
    });

    it('uses "unknown" when the server gives no reason, and lets the user retry the parked event', async () => {
      const queue = await freshQueue();
      const bad = ev();
      await queue.enqueue(bad);
      let accept = false;
      stubFetch(h, (ids) =>
        resultsResponse(ids.map((id) => (accept ? { id, result: 'inserted' as const } : { id, result: 'rejected' as const }))),
      );

      const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
      loop.start();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await queue.listFailed('tok'))[0]!.failure!.message).toBe('unknown');

      accept = true;
      expect(await loop.retryFailed()).toBe(1);
      await vi.advanceTimersByTimeAsync(2000);
      loop.stop();

      expect(await queue.countFailed('tok')).toBe(0);
      expect(await queue.listPending('tok')).toEqual([]);
    });
  });
});

describe('void_target_not_found while the target is still local', () => {
  let h: Harness;
  const resultsResponse = (results: EventResult[]) => new Response(JSON.stringify({ results }), { status: 200 });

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

  it('keeps a void queued while its target is pending, and delivers it once the target is stored', async () => {
    const queue = await freshQueue();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([s, v]);
    const stored = new Set<string>();
    let sBlocked = true;
    stubFetch(h, (ids) => {
      // Whole batch: ambiguous 409; S alone: 409 until unblocked; V alone: stored only if S was.
      if (ids.length > 1) return errorResponse(409, 'conflict');
      if (ids[0] === s.id) {
        if (sBlocked) return errorResponse(409, 'conflict');
        stored.add(s.id);
        return okResponse(ids);
      }
      if (!stored.has(s.id)) return resultsResponse([{ id: v.id, result: 'rejected', reason: 'void_target_not_found' }]);
      return okResponse(ids);
    });
    const failedEvents: string[] = [];
    const cb = makeCallbacks(h);
    cb.onEventFailed = (e) => void failedEvents.push(e.id);
    const loop = new SyncLoop('tok', 'dev', queue, cb);
    loop.start();
    await vi.advanceTimersByTimeAsync(10);

    // The void was never parked on its own, and the UI was not told it was rejected.
    expect(failedEvents).not.toContain(v.id);
    expect(h.results.some((r) => r.id === v.id && r.result === 'rejected')).toBe(false);
    expect((await queue.listFailed('tok')).map((e) => e.id)).not.toContain(v.id);
    expect((await queue.listPending('tok')).map((e) => e.id)).toContain(v.id);

    // A held void is not a sibling success: S has only strike 1 and is not parked.
    expect(await queue.countFailed('tok')).toBe(0);

    // Strike 2 on the next tick (after backoff): still nothing parked, V still waiting.
    await vi.advanceTimersByTimeAsync(2100);
    expect(await queue.countFailed('tok')).toBe(0);
    expect((await queue.listPending('tok')).map((e) => e.id)).toEqual([s.id, v.id]);
    expect(failedEvents).toEqual([]);

    // S recovers before reaching the strike limit: S is stored first, then V.
    sBlocked = false;
    await vi.advanceTimersByTimeAsync(5000);
    loop.stop();

    // (`delivered` also counts 200s that carried a rejected result, so look at the tail.)
    expect(h.delivered.slice(-2)).toEqual([s.id, v.id]);
    expect(stored.has(s.id)).toBe(true);
    expect(await queue.countPending('tok')).toBe(0);
    expect(await queue.countFailed('tok')).toBe(0);
    expect(failedEvents).toEqual([]);
  });

  it('parks the held void after its target hits the strike limit, and a retry requeues both in order', async () => {
    const queue = await freshQueue();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([s, v]);
    const stored = new Set<string>();
    let sBlocked = true;
    stubFetch(h, (ids) => {
      if (ids.length > 1) return errorResponse(409, 'conflict');
      if (ids[0] === s.id) {
        if (sBlocked) return errorResponse(409, 'conflict');
        stored.add(s.id);
        return okResponse(ids);
      }
      if (!stored.has(s.id)) return resultsResponse([{ id: v.id, result: 'rejected', reason: 'void_target_not_found' }]);
      return okResponse(ids);
    });
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(10); // strike 1
    await vi.advanceTimersByTimeAsync(2100); // strike 2
    expect(await queue.countFailed('tok')).toBe(0);
    await vi.advanceTimersByTimeAsync(4100); // strike 3: S parked
    expect((await queue.listFailed('tok')).map((e) => e.id)).toEqual([s.id]);
    await vi.advanceTimersByTimeAsync(1000); // V now finds S gone from the queue and is parked with it
    expect((await queue.listFailed('tok')).map((e) => e.id).sort()).toEqual([s.id, v.id].sort());
    expect(await queue.countPending('tok')).toBe(0);

    sBlocked = false;
    expect(await loop.retryFailed()).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    loop.stop();
    expect(h.delivered.slice(-2)).toEqual([s.id, v.id]);
    expect(await queue.countFailed('tok')).toBe(0);
    expect(await queue.countPending('tok')).toBe(0);
  });

  it('does not resend a held void every drain pause while its target is in backoff', async () => {
    const queue = await freshQueue();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([s, v]);
    stubFetch(h, (ids) => {
      if (ids.length > 1 || ids[0] === s.id) return errorResponse(409, 'conflict');
      return resultsResponse([{ id: v.id, result: 'rejected', reason: 'void_target_not_found' }]);
    });
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(10);
    const afterFirstTick = h.calls.length;
    await vi.advanceTimersByTimeAsync(1500); // well past the 250ms drain pause, before the 2s backoff
    expect(h.calls).toHaveLength(afterFirstTick);
    loop.stop();
  });

  it('backs off when a response only holds voids and accepts nothing (no 250ms hot loop)', async () => {
    const queue = await freshQueue();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([s, v]);
    // Contrived server: answers only for the void, claims its target is missing, never stores S.
    stubFetch(h, () => resultsResponse([{ id: v.id, result: 'rejected', reason: 'void_target_not_found' }]));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(1500);
    loop.stop();
    expect(h.calls.length).toBeLessThanOrEqual(1);
    expect(await queue.countPending('tok')).toBe(2);
  });

  it('tells the UI which events a manual retry requeued', async () => {
    const queue = await freshQueue();
    const a = ev();
    await queue.enqueue(a);
    await queue.markFailed([a.id], { status: 400, code: 'bad', message: 'bad', failedAt: new Date().toISOString() });
    stubFetch(h, okResponse);
    const requeued: string[][] = [];
    const cb = makeCallbacks(h);
    cb.onEventsRequeued = (ids) => void requeued.push(ids);
    const loop = new SyncLoop('tok', 'dev', queue, cb);
    expect(await loop.retryFailed()).toBe(1);
    loop.stop();
    expect(requeued).toEqual([[a.id]]);
  });

  it('queue.retryFailed returns the ids it requeued, for this token only', async () => {
    const queue = await freshQueue();
    const a = ev();
    const b = ev();
    const other = ev({ token: 'other' });
    const live = ev();
    await queue.enqueueMany([a, b, other, live]);
    const failure = { status: 400, code: 'bad', message: 'bad', failedAt: new Date().toISOString() };
    await queue.markFailed([a.id, b.id, other.id], failure);
    expect((await queue.retryFailed('tok')).sort()).toEqual([a.id, b.id].sort());
    expect(await queue.retryFailed('tok')).toEqual([]);
    expect(await queue.countFailed('other')).toBe(1);
  });

  it('reports every unit a manual retry requeued, even one parked after a separate listFailed read', async () => {
    const queue = await freshQueue();
    const a = ev();
    await queue.enqueue(a);
    await queue.markFailed([a.id], { status: 400, code: 'bad', message: 'bad', failedAt: new Date().toISOString() });
    // A stale read, as if a tick parked the unit right after the list.
    vi.spyOn(queue, 'listFailed').mockResolvedValueOnce([]);
    stubFetch(h, okResponse);
    const requeued: string[][] = [];
    const cb = makeCallbacks(h);
    cb.onEventsRequeued = (ids) => void requeued.push(ids);
    const loop = new SyncLoop('tok', 'dev', queue, cb);
    expect(await loop.retryFailed()).toBe(1);
    loop.stop();
    expect(requeued).toEqual([[a.id]]);
  });

  it('reports stored results to the UI even when queue I/O fails afterwards', async () => {
    const queue = await freshQueue();
    const a = ev();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([a, s, v]);
    vi.spyOn(queue, 'remove').mockRejectedValue(new Error('idb down'));
    stubFetch(h, () =>
      resultsResponse([
        { id: a.id, result: 'inserted' },
        { id: s.id, result: 'inserted' },
        { id: v.id, result: 'rejected', reason: 'void_target_not_found' },
      ]),
    );
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(10);
    loop.stop();
    expect(h.results.filter((r) => r.result === 'inserted').map((r) => r.id)).toEqual([a.id, s.id]);
  });

  it('parks the void together with its target when the target is parked', async () => {
    const queue = await freshQueue();
    const s = ev();
    const v = ev({ kind: 'void', voidsEventId: s.id });
    await queue.enqueueMany([s, v]);
    await queue.markFailed([s.id], { status: 400, code: 'bad', message: 'bad', failedAt: new Date().toISOString() });
    stubFetch(h, (ids) => resultsResponse(ids.map((id) => ({ id, result: 'rejected' as const, reason: 'void_target_not_found' }))));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(2000);
    loop.stop();
    expect(h.calls).toEqual([[v.id]]);
    expect((await queue.listFailed('tok')).map((e) => e.id).sort()).toEqual([s.id, v.id].sort());
    expect(await queue.countPending('tok')).toBe(0);
  });

  it('still parks a void whose target is not known locally at all', async () => {
    const queue = await freshQueue();
    const v = ev({ kind: 'void', voidsEventId: 'not-in-the-queue' });
    await queue.enqueue(v);
    stubFetch(h, () => resultsResponse([{ id: v.id, result: 'rejected', reason: 'void_target_not_found' }]));
    const loop = new SyncLoop('tok', 'dev', queue, makeCallbacks(h));
    loop.start();
    await vi.advanceTimersByTimeAsync(2000);
    loop.stop();
    expect(h.calls).toHaveLength(1);
    expect((await queue.listFailed('tok')).map((e) => e.id)).toEqual([v.id]);
    expect((await queue.listFailed('tok'))[0]!.failure).toMatchObject({ code: 'rejected', message: 'void_target_not_found' });
  });
});
