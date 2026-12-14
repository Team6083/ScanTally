import type { JobSwitches } from './switches';

/** Shapes returned by src/worker/routes/scanner.ts. Kept separate from shared/schemas since those are input schemas. */

export type JobStatus = 'open' | 'paused' | 'closed';

export interface SessionResponse extends JobSwitches {
  jobId: string;
  jobName: string;
  status: JobStatus;
  serverTime: string;
}

export interface Resolution {
  sku: string | null;
  name: string | null;
  unknownReason: 'unmapped' | 'ambiguous' | 'conversion_empty' | null;
  /** What the barcode became under the conversion rules (equal to the scan without one). */
  convertedCode?: string;
  ruleId?: string | null;
  multiplier?: number;
  warnings?: string[];
}

export interface EventResult {
  id: string;
  result: 'inserted' | 'duplicate' | 'rejected';
  reason?: string;
  late?: boolean;
  resolution?: Resolution | null;
  /** Quantity this scan added to its line: the entered quantity times the conversion multiplier. */
  effectiveQuantity?: number | null;
  skuTotal?: number | null;
  /** Server verdict of the duplicate warning: an earlier live scan of this barcode exists in the job. */
  alreadyScanned?: boolean;
}

export interface EventsResponse {
  results: EventResult[];
}

export interface RecentEvent {
  id: string;
  kind: 'scan' | 'void';
  barcode: string | null;
  quantity: number | null;
  location: string | null;
  voided: boolean;
  late: boolean;
  lateDecision: 'accepted' | 'rejected' | null;
  clientScannedAt: string;
  resolution: Resolution | null;
  effectiveQuantity?: number | null;
  skuTotal: number | null;
}

export interface StateResponse extends JobSwitches {
  jobId: string;
  jobName: string;
  status: JobStatus;
  serverTime: string;
  recentEvents: RecentEvent[];
}

/** POST /api/scan/mappings: the new job mapping and how the barcode resolves with it. */
export interface MappingResponse {
  id: string;
  sku: string;
  resolution: Resolution | null;
  skuTotal: number | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/** Why an event was moved out of the delivery queue: the server answered with a permanent 4xx. */
export interface FailureInfo {
  status: number;
  code: string;
  message: string;
  /** ISO timestamp of when the event was moved to the failed state. */
  failedAt: string;
}

/** A scan/void event as kept in the local offline queue, before the server has acknowledged it. */
export interface QueuedEvent {
  id: string;
  token: string;
  kind: 'scan' | 'void';
  barcode?: string;
  quantity?: number;
  /** Location the device was at when it scanned (location jobs only). */
  location?: string;
  voidsEventId?: string;
  /** Events sharing a groupId are delivered and acknowledged as one unit (Edit qty: void + new scan). */
  groupId?: string;
  clientScannedAt: string;
  enqueuedAt: string;
  /** Set once the server permanently rejected the event's request. Failed events stay stored but are no longer sent. */
  failure?: FailureInfo;
}

export type FeedbackKind = 'known' | 'unknown' | 'rejected' | 'queued' | 'warning';
