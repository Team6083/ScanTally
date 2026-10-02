import { ApiError, getState } from './api';
import type { StateResponse } from './types';

const POLL_INTERVAL_MS = 5000;

export interface PollCallbacks {
  onState(state: StateResponse): void;
  onJobRejected(): void;
}

export class StatePoller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private running = false;

  constructor(
    private readonly token: string,
    private readonly deviceId: string,
    private readonly callbacks: PollCallbacks,
  ) {}

  start(): void {
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    if (this.timer !== null) clearTimeout(this.timer);
  }

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') this.schedule(0);
  };

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    if (document.visibilityState !== 'visible') {
      this.schedule(POLL_INTERVAL_MS);
      return;
    }
    this.running = true;
    try {
      const state = await getState(this.token, this.deviceId);
      this.callbacks.onState(state);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        this.callbacks.onJobRejected();
        this.stop();
        return;
      }
      // Network errors are expected while offline; just retry on the next tick.
    } finally {
      this.running = false;
      this.schedule(POLL_INTERVAL_MS);
    }
  }
}
