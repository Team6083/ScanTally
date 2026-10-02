/**
 * Builds per-SKU / unknown summary lines from scan_events. Pure, no I/O.
 *
 * Totals rule (spec.md "Data model"): an event counts if it is not voided and either
 * late = 0 or late_decision = 'accepted'.
 */

import type { BarcodeResolution } from './resolution';

export type EventKind = 'scan' | 'void' | 'correction';

export interface AggregationEvent {
  id: string;
  kind: EventKind;
  /** resolutionKey() value for this event's barcode. */
  key: string;
  /** null for void events. */
  quantity: number | null;
  /** target event id for void events, else null. */
  voidsEventId: string | null;
  late: boolean;
  lateDecision: 'accepted' | 'rejected' | null;
}

export interface SummaryLine {
  lineKey: string;
  lineType: 'sku' | 'unknown';
  sku: string | null;
  quantity: number;
  barcodes: string[];
  unknownReason: 'unmapped' | 'ambiguous' | null;
}

export function eventCounts(e: Pick<AggregationEvent, 'late' | 'lateDecision'>): boolean {
  return !e.late || e.lateDecision === 'accepted';
}

export function lineKeyFor(resolution: BarcodeResolution, key: string): string {
  return resolution.kind === 'resolved' ? `sku:${resolution.sku}` : `unknown:${key}`;
}

interface MutableLine {
  lineType: 'sku' | 'unknown';
  sku: string | null;
  quantity: number;
  barcodes: Set<string>;
  unknownReason: 'unmapped' | 'ambiguous' | null;
}

export function buildSummary(
  events: AggregationEvent[],
  resolve: (key: string) => BarcodeResolution,
): SummaryLine[] {
  const counted = events.filter(eventCounts);
  const voidedIds = new Set(
    counted
      .filter((e): e is AggregationEvent & { voidsEventId: string } => e.kind === 'void' && e.voidsEventId !== null)
      .map((e) => e.voidsEventId),
  );

  const lines = new Map<string, MutableLine>();

  for (const e of counted) {
    if (e.kind === 'void') continue;
    if (voidedIds.has(e.id)) continue;
    if (e.quantity === null) continue;

    const resolution = resolve(e.key);
    const lineKey = lineKeyFor(resolution, e.key);

    let line = lines.get(lineKey);
    if (!line) {
      line = {
        lineType: resolution.kind === 'resolved' ? 'sku' : 'unknown',
        sku: resolution.kind === 'resolved' ? resolution.sku : null,
        quantity: 0,
        barcodes: new Set(),
        unknownReason: resolution.kind === 'unknown' ? resolution.reason : null,
      };
      lines.set(lineKey, line);
    }

    line.quantity += e.quantity;
    line.barcodes.add(e.key);
  }

  return [...lines.entries()]
    .map(([lineKey, l]) => ({
      lineKey,
      lineType: l.lineType,
      sku: l.sku,
      quantity: l.quantity,
      barcodes: [...l.barcodes].sort(),
      unknownReason: l.unknownReason,
    }))
    .sort((a, b) => a.lineKey.localeCompare(b.lineKey));
}
