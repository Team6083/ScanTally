/**
 * Duplicate-warning rule. Pure, no I/O.
 *
 * A scan is "already scanned" when an earlier live scan of the same job carries the same resolution
 * key, whatever device or location it came from. The scan itself is always recorded; this only
 * decides whether the scanner warns about it.
 */

import { eventCounts, type AggregationEvent } from './aggregation';

export type DuplicateCheckEvent = Pick<AggregationEvent, 'id' | 'kind' | 'key' | 'late' | 'lateDecision' | 'voidsEventId'>;

/**
 * `events` must be in arrival order (server_received_at, then position within one request); that
 * order is what "earlier" means. A live scan counts per eventCounts() and is not voided by a counted
 * void, wherever that void sits in the order, so an Edit qty replacement (whose target is voided in
 * the same group) and a re-scan after an undo are never flagged.
 */
export function findAlreadyScanned(events: DuplicateCheckEvent[]): Set<string> {
  const voided = new Set(
    events
      .filter((e) => e.kind === 'void' && e.voidsEventId !== null && eventCounts(e))
      .map((e) => e.voidsEventId as string),
  );

  const seenKeys = new Set<string>();
  const flagged = new Set<string>();
  for (const e of events) {
    if (e.kind !== 'scan') continue;
    if (seenKeys.has(e.key)) flagged.add(e.id);
    if (eventCounts(e) && !voided.has(e.id)) seenKeys.add(e.key);
  }
  return flagged;
}
