/**
 * Builds per-SKU / unknown summary lines from scan_events. Pure, no I/O.
 *
 * Totals rule: an event counts if it is not voided and either
 * late = 0 or late_decision = 'accepted'.
 */

import type { BarcodeResolution, ResolutionSource } from './resolution';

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
  /** Location code the event was recorded at; null when the job does not switch locations. */
  location?: string | null;
  late: boolean;
  lateDecision: 'accepted' | 'rejected' | null;
}

/** A barcode key contributing to a line, with the layer that resolved it (null for unknown lines). */
export interface SummaryBarcode {
  barcode: string;
  source: ResolutionSource | null;
}

export type SummaryLineType = 'sku' | 'unknown' | 'barcode';

export interface SummaryLine {
  lineKey: string;
  lineType: SummaryLineType;
  /** Location code of a location x line row; null when the job does not switch locations. */
  location: string | null;
  sku: string | null;
  quantity: number;
  barcodes: SummaryBarcode[];
  unknownReason: 'unmapped' | 'ambiguous' | null;
}

export function eventCounts(e: Pick<AggregationEvent, 'late' | 'lateDecision'>): boolean {
  return !e.late || e.lateDecision === 'accepted';
}

export function lineKeyFor(resolution: BarcodeResolution, key: string): string {
  return resolution.kind === 'resolved' ? `sku:${resolution.sku}` : `unknown:${key}`;
}

export interface SummaryOptions {
  /** false: the barcode is the item, one line per barcode; the resolver is never consulted. Default true. */
  skuResolution?: boolean;
  /** true: lines are grouped by (location, base line key). Default false. */
  locationSwitching?: boolean;
}

/** Line key of a location x line row. Without locations the base key is used unchanged. */
export function locatedLineKey(location: string, baseKey: string): string {
  return `loc:${encodeURIComponent(location)}|${baseKey}`;
}

interface MutableLine {
  baseKey: string;
  location: string | null;
  lineType: SummaryLineType;
  sku: string | null;
  quantity: number;
  barcodes: Map<string, ResolutionSource | null>;
  unknownReason: 'unmapped' | 'ambiguous' | null;
}

export function buildSummary(
  events: AggregationEvent[],
  resolve: (key: string) => BarcodeResolution,
  options: SummaryOptions = {},
): SummaryLine[] {
  const skuResolution = options.skuResolution ?? true;
  const locationSwitching = options.locationSwitching ?? false;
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

    const resolution: BarcodeResolution | null = skuResolution ? resolve(e.key) : null;
    const baseKey = resolution ? lineKeyFor(resolution, e.key) : `barcode:${e.key}`;
    const location = locationSwitching ? (e.location ?? '') : null;
    const lineKey = location === null ? baseKey : locatedLineKey(location, baseKey);

    let line = lines.get(lineKey);
    if (!line) {
      line = {
        baseKey,
        location,
        lineType: !resolution ? 'barcode' : resolution.kind === 'resolved' ? 'sku' : 'unknown',
        sku: resolution?.kind === 'resolved' ? resolution.sku : null,
        quantity: 0,
        barcodes: new Map(),
        unknownReason: resolution?.kind === 'unknown' ? resolution.reason : null,
      };
      lines.set(lineKey, line);
    }

    line.quantity += e.quantity;
    line.barcodes.set(e.key, resolution?.kind === 'resolved' ? resolution.source : null);
  }

  const cmp = (a: string, b: string) => a.localeCompare(b);
  return [...lines.entries()]
    .map(([lineKey, l]) => ({
      lineKey,
      lineType: l.lineType,
      location: l.location,
      sku: l.sku,
      quantity: l.quantity,
      barcodes: [...l.barcodes.entries()]
        .map(([barcode, source]) => ({ barcode, source }))
        .sort((a, b) => (a.barcode < b.barcode ? -1 : a.barcode > b.barcode ? 1 : 0)),
      unknownReason: l.unknownReason,
      baseKey: l.baseKey,
    }))
    .sort((a, b) => (locationSwitching ? cmp(a.location ?? '', b.location ?? '') || cmp(a.baseKey, b.baseKey) : cmp(a.lineKey, b.lineKey)))
    .map(({ baseKey: _baseKey, ...line }) => line);
}
