import type { EventResult, QueuedEvent, Resolution } from './types';

/** A scan/void as shown in the local recent list. Pure data, kept apart from app.ts so it is testable. */
export interface LocalRecentEntry {
  id: string;
  kind: 'scan' | 'void';
  barcode: string | null;
  quantity: number | null;
  clientScannedAt: string;
  status: 'queued' | 'inserted' | 'duplicate' | 'rejected' | 'failed';
  resolution: Resolution | null;
  skuTotal: number | null;
  /** What the server counted for this scan (quantity x conversion multiplier); null until it answered. */
  effectiveQuantity?: number | null;
  voided: boolean;
  /** Location the scan was recorded at (location jobs). */
  location?: string | null;
  /** The server said an earlier live scan of this barcode exists (duplicate warning). */
  alreadyScanned?: boolean;
}

/** The quantity to show as "+N": what the server counted (after the conversion multiplier), else what was entered. */
export function countedQuantity(entry: Pick<LocalRecentEntry, 'quantity' | 'effectiveQuantity'>): number {
  return entry.effectiveQuantity ?? entry.quantity ?? 1;
}

/**
 * Whether a scan can be undone/edited on its own: not already voided, and the server stored it or
 * will (`queued`: its void is queued after it and the sync loop delivers them in order).
 */
export function isUndoableScan(entry: LocalRecentEntry): boolean {
  return entry.kind === 'scan' && !entry.voided && entry.status !== 'rejected' && entry.status !== 'failed';
}

function newestScan(entries: Iterable<LocalRecentEntry>): LocalRecentEntry | null {
  let newest: LocalRecentEntry | null = null;
  for (const entry of entries) {
    if (entry.kind !== 'scan') continue;
    if (!newest || entry.clientScannedAt > newest.clientScannedAt) newest = entry;
  }
  return newest;
}

/**
 * True when the newest scan was `rejected` or `failed`, i.e. never stored by the server. Undo / Edit
 * qty are then unavailable (no fallback to an older scan) until the user scans again.
 */
export function isLastScanNotRecorded(entries: Iterable<LocalRecentEntry>): boolean {
  const newest = newestScan(entries);
  return !!newest && (newest.status === 'rejected' || newest.status === 'failed');
}

/**
 * The scan Undo / Edit qty may target: the newest live scan, except that when the newest scan itself
 * was not recorded (rejected/failed) there is nothing to undo and no older scan is offered. A voided
 * newest scan does not block: the next undo goes to the previous live scan.
 */
export function findLastUndoableScan(entries: Iterable<LocalRecentEntry>): LocalRecentEntry | null {
  const list = Array.from(entries);
  if (isLastScanNotRecorded(list)) return null;
  let best: LocalRecentEntry | null = null;
  for (const entry of list) {
    if (!isUndoableScan(entry)) continue;
    if (!best || entry.clientScannedAt > best.clientScannedAt) best = entry;
  }
  return best;
}

/**
 * Applies a server result to the local recent list. A rejected void never applied, so its optimistic
 * strike-through on the target is removed; a void that is finally stored (e.g. after a manual retry
 * of a parked void) puts the strike-through back.
 */
export function applyEventResult(recent: Map<string, LocalRecentEntry>, event: QueuedEvent, result: EventResult): void {
  const entry = recent.get(event.id);
  if (entry) {
    entry.status = result.result;
    entry.resolution = result.resolution ?? null;
    entry.skuTotal = result.skuTotal ?? null;
    entry.effectiveQuantity = result.effectiveQuantity ?? null;
    entry.alreadyScanned = result.alreadyScanned === true;
  }
  if (event.kind === 'void' && event.voidsEventId) {
    const target = recent.get(event.voidsEventId);
    if (target) target.voided = result.result !== 'rejected';
  }
}

/**
 * Commit-time lookup for Undo / Edit qty. The target id is captured when the confirm window or the
 * overlay opens; this returns that exact entry only if it is still undoable. It never falls back to
 * another scan, so the user cannot void a scan other than the one they saw. Null means: cancel.
 */
export function resolveUndoTarget(recent: Map<string, LocalRecentEntry>, id: string | null): LocalRecentEntry | null {
  if (id === null) return null;
  const entry = recent.get(id);
  return entry && isUndoableScan(entry) ? entry : null;
}

/** Events parked as failed and then requeued by "Retry failed" are pending again: show them as queued. */
export function markRequeued(recent: Map<string, LocalRecentEntry>, ids: Iterable<string>): void {
  for (const id of ids) {
    const entry = recent.get(id);
    if (entry && entry.status === 'failed') entry.status = 'queued';
  }
}
