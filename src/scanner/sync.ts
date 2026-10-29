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
}

/**
 * A permanent failure will never succeed by retrying the same request: any 4xx except 403/404
 * (job gone: handled separately), 401/407 (gateway or proxy auth, fixable outside the request),
 * 408 (timeout) and 429 (rate limit). Network errors, 5xx, 408 and
 * 429 are retryable and keep the events queued.
 */
export function isPermanentFailure(err: unknown): err is ApiError {
  if (!(err instanceof ApiError)) return false;
  const { status } = err;
  if (status < 400 || status >= 500) return false;
  return ![401, 403, 404, 407, 408, 429].includes(status);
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
  private unconfirmedPark = false;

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
   * Sends the batch; if the server permanently rejects it, retries unit by unit (a group is never
   * split) so the offending unit can be parked as failed while the rest is still delivered.
   * Retryable errors (and 403/404) propagate to the caller with delivered units already removed.
   *
   * Parking rule (never lose scans, never loop hot): a unit is only parked when there is evidence
   * the unit itself is bad, not the path to the server (a WAF/proxy/misconfig answering 400 to
   * everything). Evidence = another unit in this tick was accepted. Without evidence:
   *  - if every unit failed with the same status+code, nothing is parked and the error is rethrown
   *    so the normal backoff applies (events stay queued);
   *  - otherwise (or for a lone unit) we park, but only once until some request succeeds again
   *    (`unconfirmedPark`); further unconfirmed failures back off instead of draining the queue
   *    into the failed state. A wrongly parked unit can always be retried from the menu.
   */
  private async sendBatch(batch: QueuedEvent[]): Promise<void> {
    try {
      await this.deliver(batch);
      this.unconfirmedPark = false;
    } catch (err) {
      if (!isPermanentFailure(err)) throw err;
      const units = splitUnits(batch);
      const failures: { unit: QueuedEvent[]; err: ApiError }[] = [];
      let delivered = false;
      if (units.length === 1) {
        failures.push({ unit: units[0]!, err });
      } else {
        for (const unit of units) {
          try {
            await this.deliver(unit);
            delivered = true;
            this.unconfirmedPark = false;
          } catch (unitErr) {
            if (!isPermanentFailure(unitErr)) throw unitErr;
            failures.push({ unit, err: unitErr });
          }
        }
      }
      if (failures.length === 0) return;
      if (!delivered) {
        const first = failures[0]!.err;
        const sameEverywhere = failures.every((f) => f.err.status === first.status && f.err.code === first.code);
        if (this.unconfirmedPark || (units.length > 1 && sameEverywhere)) throw first;
        this.unconfirmedPark = true;
      }
      for (const f of failures) await this.fail(f.unit, f.err);
    }
  }

  private async deliver(events: QueuedEvent[]): Promise<void> {
    const { results } = await postEvents(this.token, this.deviceId, events);
    const byId = new Map(events.map((e) => [e.id, e]));
    const resolvedIds: string[] = [];
    for (const result of results) {
      const event = byId.get(result.id);
      if (!event) continue;
      this.callbacks.onEventResult(event, result);
      resolvedIds.push(result.id);
    }
    await this.queue.remove(resolvedIds);
  }

  /**
   * Parks the unit as failed instead of deleting it. duplicate_event_id is deliberately not treated
   * as success: the server only returns it (400) when one request repeats an id, so nothing was
   * stored; an already-stored id comes back as a 200 with result "duplicate" instead.
   */
  private async fail(unit: QueuedEvent[], err: ApiError): Promise<void> {
    const failure: FailureInfo = {
      status: err.status,
      code: err.code,
      message: err.message,
      failedAt: new Date().toISOString(),
    };
    await this.queue.markFailed(
      unit.map((e) => e.id),
      failure,
    );
    for (const e of unit) this.callbacks.onEventFailed(e, failure);
  }

  /** Requeues every failed event for this token and syncs again right away. */
  async retryFailed(): Promise<number> {
    const count = await this.queue.retryFailed(this.token);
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
        this.callbacks.onOnlineStateChange(false);
        this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
        this.schedule(this.backoffMs);
      }
    } finally {
      this.running = false;
    }
  }
}
