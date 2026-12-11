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
  voided: boolean;
}

/**
 * The newest scan Undo / Edit qty may target. A `rejected` or `failed` (parked) scan was never stored
 * by the server, so a void for it would only be rejected with void_target_not_found; skip it and
 * fall back to the user's real previous scan. A `queued` scan is still fine: its void is queued
 * after it and the sync loop delivers them in order.
 */
export function findLastUndoableScan(entries: Iterable<LocalRecentEntry>): LocalRecentEntry | null {
  let best: LocalRecentEntry | null = null;
  for (const entry of entries) {
    if (entry.kind !== 'scan' || entry.voided) continue;
    if (entry.status === 'rejected' || entry.status === 'failed') continue;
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
  }
  if (event.kind === 'void' && event.voidsEventId) {
    const target = recent.get(event.voidsEventId);
    if (target) target.voided = result.result !== 'rejected';
  }
}
