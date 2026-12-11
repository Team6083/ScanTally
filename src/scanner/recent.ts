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
export function isUndoableScan(entry: LocalRecentEntry): boolean {
  return entry.kind === 'scan' && !entry.voided && entry.status !== 'rejected' && entry.status !== 'failed';
}

export function findLastUndoableScan(entries: Iterable<LocalRecentEntry>): LocalRecentEntry | null {
  let best: LocalRecentEntry | null = null;
  for (const entry of entries) {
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
