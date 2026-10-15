import { ApiError, postEvents } from './api';
import type { Queue } from './lib/queue';
import type { EventResult, QueuedEvent } from './types';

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

  private async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      const pending = await this.queue.listPending(this.token);
      this.callbacks.onPendingCountChange(pending.length);
      if (pending.length === 0) {
        this.schedule(IDLE_POLL_MS);
        return;
      }

      const batch = buildBatch(pending);
      try {
        const { results } = await postEvents(this.token, this.deviceId, batch);
        const byId = new Map(batch.map((e) => [e.id, e]));
        const resolvedIds: string[] = [];
        for (const result of results) {
          const event = byId.get(result.id);
          if (!event) continue;
          this.callbacks.onEventResult(event, result);
          resolvedIds.push(result.id);
        }
        await this.queue.remove(resolvedIds);

        this.backoffMs = MIN_BACKOFF_MS;
        this.callbacks.onOnlineStateChange(true);
        const remaining = await this.queue.countPending(this.token);
        this.callbacks.onPendingCountChange(remaining);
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
