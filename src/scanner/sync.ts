import { ApiError, postEvents } from './api';
import type { Queue } from './lib/queue';
import type { EventResult, FailureInfo, QueuedEvent } from './types';

const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30000;
const IDLE_POLL_MS = 4000;
const DRAIN_PAUSE_MS = 250;
export const BATCH_SIZE = 50;

export interface SyncCallbacks {
  onEventResult(event: QueuedEvent, result: EventResult): void;
  onPendingCountChange(count: number): void;
  onOnlineStateChange(online: boolean): void;
  onJobRejected(): void;
  /** Number of events parked in the local failed state (permanently rejected by the server). */
  onFailedCountChange(count: number): void;
  /** Called when an event is parked as failed, so the UI can stop showing it as queued. */
  onEventFailed(event: QueuedEvent, failure: FailureInfo): void;
  /** Called with the ids of parked events that "retry failed" put back in the queue. */
  onEventsRequeued?(ids: string[]): void;
}

/** What one delivered request did: events the server accepted (inserted/duplicate) and voids kept queued. */
interface DeliverOutcome {
  accepted: number;
  held: number;
}

/**
 * Thrown when a request only produced held voids (nothing accepted): the tick backs off like after
 * an error, so a void waiting for its target is not resent every drain pause. It is not a network
 * problem, so the UI is not told it is offline.
 */
class HeldBackoff extends Error {}

export type FailureClass = 'definitive' | 'ambiguous' | 'retryable';

/** Ambiguous 4xx: park a unit that alone fails this many times in a row (see sendBatch). */
export const AMBIGUOUS_STRIKES = 3;

const DEFINITIVE_STATUSES = [400, 413, 422];
const RETRYABLE_STATUSES = [401, 403, 404, 407, 408, 429];

/**
 * - definitive (400, 413, 422): the server rejected this specific payload; retrying cannot help.
 * - retryable: network errors, 5xx, and 401/403/404/407/408/429 (auth, routing, job or rate state,
 *   not the payload). Backoff, events stay queued. 403/404 are handled as job-rejected by tick.
 * - ambiguous: any other 4xx (405, 409, 410, 414, 415, ...). Could be the payload or a gateway.
 */
export function classifyFailure(err: unknown): FailureClass {
  if (!(err instanceof ApiError)) return 'retryable';
  const { status } = err;
  if (status < 400 || status >= 500) return 'retryable';
  if (DEFINITIVE_STATUSES.includes(status)) return 'definitive';
  if (RETRYABLE_STATUSES.includes(status)) return 'retryable';
  return 'ambiguous';
}

/** Splits a batch (as built by buildBatch) into its delivery units: a whole group, or a single event. */
export function splitUnits(batch: QueuedEvent[]): QueuedEvent[][] {
  const units: QueuedEvent[][] = [];
  const byGroup = new Map<string, QueuedEvent[]>();
  for (const event of batch) {
    if (!event.groupId) {
      units.push([event]);
      continue;
    }
    let unit = byGroup.get(event.groupId);
    if (!unit) {
      unit = [];
      byGroup.set(event.groupId, unit);
      units.push(unit);
    }
    unit.push(event);
  }
  return units;
}

/**
 * Takes up to BATCH_SIZE events in queue order, but never splits a group: when a grouped event is
 * reached, all pending members of its group are pulled in together (void first, so the server
 * sees the void before the replacement scan).
 */
export function buildBatch(pending: QueuedEvent[]): QueuedEvent[] {
  const batch: QueuedEvent[] = [];
  const taken = new Set<string>();
  for (const event of pending) {
    if (taken.has(event.id)) continue;
    const unit = event.groupId
      ? pending.filter((e) => e.groupId === event.groupId).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'void' ? -1 : 1))
      : [event];
    if (batch.length > 0 && batch.length + unit.length > BATCH_SIZE) break;
    for (const e of unit) {
      taken.add(e.id);
      batch.push(e);
    }
  }
  return batch;
}

export class SyncLoop {
  private backoffMs = MIN_BACKOFF_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private running = false;
  /** Consecutive solo failures with an ambiguous 4xx, per unit. Cleared by any request in which the server accepted at least one event. */
  private readonly strikes = new Map<string, number>();
  /** Bumped on every park, so a tick can tell whether it made progress. */
  private parkCount = 0;

  constructor(
    private readonly token: string,
    private readonly deviceId: string,
    private readonly queue: Queue,
    private readonly callbacks: SyncCallbacks,
  ) {}

  start(): void {
    this.schedule(0);
    window.addEventListener('online', this.onOnline);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    window.removeEventListener('online', this.onOnline);
  }

  /** Call right after enqueueing a new event, to skip the idle wait. */
  notifyNewItem(): void {
    this.backoffMs = MIN_BACKOFF_MS;
    this.schedule(0);
  }

  private onOnline = (): void => {
    this.backoffMs = MIN_BACKOFF_MS;
    this.schedule(0);
  };

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  /**
   * Sends the batch; on a 4xx it retries unit by unit (a group is never split) so the offending
   * unit can be parked while the rest is still delivered. A 5xx/network/retryable error at any
   * point stops the tick and leaves everything not yet delivered or parked queued.
   *
   * Parking is decided by status class (see classifyFailure):
   *  - definitive (400/413/422): park the unit as soon as it fails alone, no sibling success needed.
   *  - ambiguous 4xx: park immediately if another unit was accepted by the server in this tick (a request in which at least one event was inserted/duplicate; the path works, so
   *    the unit is the problem); otherwise count a strike for the unit and park on the
   *    AMBIGUOUS_STRIKES-th consecutive solo failure. Until then it stays queued and the error is
   *    rethrown so the normal backoff applies (no hot loop).
   *    A unit that was only put on hold (see deliver) is not a sibling success.
   *  - anything else is never parked.
   * Scans are never deleted; parked units can be retried or exported from the menu.
   */
  private async sendBatch(batch: QueuedEvent[]): Promise<void> {
    try {
      const parkedBefore = this.parkCount;
      const outcome = await this.deliver(batch);
      if (outcome.held > 0 && outcome.accepted === 0 && this.parkCount === parkedBefore) throw new HeldBackoff('held');
      return;
    } catch (err) {
      if (classifyFailure(err) === 'retryable') throw err;
      const units = splitUnits(batch);
      const parkedBefore = this.parkCount;
      const ambiguous: { unit: QueuedEvent[]; err: ApiError }[] = [];
      // True once a request in this tick had at least one event accepted by the server.
      let delivered = false;
      let anyHeld = false;
      for (const unit of units) {
        try {
          // A single-unit batch has already been sent alone; reuse its error instead of resending.
          if (units.length === 1) throw err;
          const outcome = await this.deliver(unit);
          // Only events the server actually accepted prove the path works; a void kept on hold does not.
          if (outcome.accepted > 0) delivered = true;
          else if (outcome.held > 0) anyHeld = true;
        } catch (unitErr) {
          const kind = classifyFailure(unitErr);
          if (kind === 'retryable') throw unitErr;
          if (kind === 'definitive') await this.fail(unit, unitErr as ApiError);
          else ambiguous.push({ unit, err: unitErr as ApiError });
        }
      }
      let held: ApiError | null = null;
      for (const { unit, err: unitErr } of ambiguous) {
        const key = unit.map((e) => e.id).sort().join(',');
        const count = (this.strikes.get(key) ?? 0) + 1;
        if (delivered || count >= AMBIGUOUS_STRIKES) {
          this.strikes.delete(key);
          await this.fail(unit, unitErr);
        } else {
          this.strikes.set(key, count);
          held = unitErr;
        }
      }
      if (held) throw held;
      // Parking a unit changes what a held void is waiting for, so retry soon instead of backing off.
      if (anyHeld && !delivered && this.parkCount === parkedBefore) throw new HeldBackoff('held');
    }
  }

  /**
   * A 200 can still carry per-event `rejected` results (bad barcode, unknown void target, a rejected
   * group, ...). Those never applied and resending cannot help, so they are parked like a permanent
   * 4xx instead of being dropped. `duplicate` is a separate result and stays a silent success.
   *
   * One exception: a void rejected with `void_target_not_found` whose target scan is still queued
   * locally is not permanent, the server just has not stored the target yet (for example the target
   * hit an ambiguous 4xx and was isolated). That unit is kept queued behind its target and the UI is
   * not told it was rejected. If the target is parked (or rejected in this same response) the void is
   * parked with it, so a manual retry requeues both and they are delivered in order.
   */
  private async deliver(events: QueuedEvent[]): Promise<DeliverOutcome> {
    const { results } = await postEvents(this.token, this.deviceId, events);
    const byId = new Map(events.map((e) => [e.id, e]));
    const accepted: string[] = [];
    const rejected: QueuedEvent[] = [];
    const reasonById = new Map<string, string>();
    const known: { event: QueuedEvent; result: EventResult }[] = [];
    for (const result of results) {
      const event = byId.get(result.id);
      if (!event) continue;
      known.push({ event, result });
      if (result.result === 'rejected') {
        rejected.push(event);
        reasonById.set(event.id, result.reason ?? 'unknown');
      } else {
        accepted.push(result.id);
      }
    }
    if (accepted.length > 0) this.strikes.clear();

    // Units that may still be put on hold; only their results wait for the hold decision, which
    // needs queue I/O. Everything else is reported first, so a storage error cannot hide it from the UI.
    const maybeHeld = new Set<string>();
    for (const unit of splitUnits(rejected)) {
      if (unit.some((e) => reasonById.get(e.id) === 'void_target_not_found' && !!e.voidsEventId)) {
        for (const e of unit) maybeHeld.add(e.id);
      }
    }
    for (const { event, result } of known) {
      if (!maybeHeld.has(event.id)) this.callbacks.onEventResult(event, result);
    }

    await this.queue.remove(accepted);

    const held = new Set<string>();
    if (maybeHeld.size > 0) {
      const pendingIds = new Set((await this.queue.listPending(this.token)).map((e) => e.id));
      const rejectedIds = new Set(rejected.map((e) => e.id));
      for (const unit of splitUnits(rejected.filter((e) => maybeHeld.has(e.id)))) {
        const waiting = unit.some(
          (e) =>
            reasonById.get(e.id) === 'void_target_not_found' &&
            !!e.voidsEventId &&
            pendingIds.has(e.voidsEventId) &&
            !rejectedIds.has(e.voidsEventId),
        );
        if (waiting) for (const e of unit) held.add(e.id);
      }
    }

    for (const { event, result } of known) {
      if (maybeHeld.has(event.id) && !held.has(event.id)) this.callbacks.onEventResult(event, result);
    }
    // One park per unit so a group is never half-parked; its members share the root reason.
    for (const unit of splitUnits(rejected.filter((e) => !held.has(e.id)))) {
      const reasons = unit.map((e) => reasonById.get(e.id)!);
      const message = reasons.find((r) => r !== 'group_rejected') ?? reasons[0]!;
      await this.park(unit, { status: 200, code: 'rejected', message, failedAt: new Date().toISOString() });
    }
    return { accepted: accepted.length, held: held.size };
  }

  /**
   * Parks the unit as failed instead of deleting it. duplicate_event_id is deliberately not treated
   * as success: the server only returns it (400) when one request repeats an id, so nothing was
   * stored; an already-stored id comes back as a 200 with result "duplicate" instead.
   */
  private async fail(unit: QueuedEvent[], err: ApiError): Promise<void> {
    await this.park(unit, { status: err.status, code: err.code, message: err.message, failedAt: new Date().toISOString() });
  }

  private async park(unit: QueuedEvent[], failure: FailureInfo): Promise<void> {
    this.parkCount++;
    await this.queue.markFailed(
      unit.map((e) => e.id),
      failure,
    );
    for (const e of unit) this.callbacks.onEventFailed(e, failure);
    this.callbacks.onFailedCountChange(await this.queue.countFailed(this.token));
  }

  /** Requeues every failed event for this token and syncs again right away. */
  async retryFailed(): Promise<number> {
    // The queue reports the ids it actually requeued, so a unit parked by a concurrent tick is not missed.
    const ids = await this.queue.retryFailed(this.token);
    const count = ids.length;
    if (count > 0) this.callbacks.onEventsRequeued?.(ids);
    this.callbacks.onFailedCountChange(await this.queue.countFailed(this.token));
    this.notifyNewItem();
    return count;
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      const pending = await this.queue.listPending(this.token);
      this.callbacks.onPendingCountChange(pending.length);
      this.callbacks.onFailedCountChange(await this.queue.countFailed(this.token));
      if (pending.length === 0) {
        this.schedule(IDLE_POLL_MS);
        return;
      }

      const batch = buildBatch(pending);
      try {
        await this.sendBatch(batch);

        this.backoffMs = MIN_BACKOFF_MS;
        this.callbacks.onOnlineStateChange(true);
        const remaining = await this.queue.countPending(this.token);
        this.callbacks.onPendingCountChange(remaining);
        this.callbacks.onFailedCountChange(await this.queue.countFailed(this.token));
        this.schedule(remaining > 0 ? DRAIN_PAUSE_MS : IDLE_POLL_MS);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          this.callbacks.onJobRejected();
          this.stop();
          return;
        }
        // HeldBackoff means the server answered 200 (only held voids), so the device is online.
        this.callbacks.onOnlineStateChange(err instanceof HeldBackoff);
        this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
        this.schedule(this.backoffMs);
      }
    } finally {
      this.running = false;
    }
  }
}
