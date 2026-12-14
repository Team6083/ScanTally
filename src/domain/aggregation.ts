/**
 * Builds per-SKU / unknown summary lines from scan_events. Pure, no I/O.
 *
 * Totals rule: an event counts if it is not voided and either
 * late = 0 or late_decision = 'accepted'.
 */

import type { ConversionResult, ConversionWarning } from './conversion';
import type { BarcodeResolution, ResolutionSource, UnknownReasonCode } from './resolution';

export type EventKind = 'scan' | 'void' | 'correction';

export interface AggregationEvent {
  id: string;
  kind: EventKind;
  /** resolutionKey() value for this event's barcode, before conversion. */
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

/** A raw barcode key contributing to a line, with how it was converted and the layer that resolved it (null for unknown lines). */
export interface SummaryBarcode {
  /** The key as scanned (resolutionKey()), before conversion. */
  barcode: string;
  source: ResolutionSource | null;
  /** The conversion rule that matched; null when none did. */
  ruleId: string | null;
  /** What resolution ran on: the input after conversion (equal to `barcode` without a rule). */
  convertedCode: string;
  multiplier: number;
  /**
   * This barcode's contribution to the line: sum of quantity x multiplier. Null only for rows
   * frozen before conversion rules whose line has several barcodes (the split was never stored).
   */
  effectiveQuantity: number | null;
  warnings: ConversionWarning[];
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
  unknownReason: UnknownReasonCode | null;
}

export function eventCounts(e: Pick<AggregationEvent, 'late' | 'lateDecision'>): boolean {
  return !e.late || e.lateDecision === 'accepted';
}

/** `convertedCode` is the key that was resolved; unknown lines group by it. */
export function lineKeyFor(resolution: BarcodeResolution, convertedCode: string): string {
  return resolution.kind === 'resolved' ? `sku:${resolution.sku}` : `unknown:${convertedCode}`;
}

export interface SummaryOptions {
  /** false: the barcode is the item, one line per barcode; the resolver is never consulted. Default true. */
  skuResolution?: boolean;
  /** true: lines are grouped by (location, base line key). Default false. */
  locationSwitching?: boolean;
  /** Rewrites a raw key before resolution and gives the quantity multiplier. Default: keys pass through unchanged. */
  convert?: (key: string) => ConversionResult;
}

const passThrough = (key: string): ConversionResult => ({ convertedCode: key, ruleId: null, multiplier: 1, warnings: [], empty: false });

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
  barcodes: Map<string, SummaryBarcode>;
  unknownReason: UnknownReasonCode | null;
}

export function buildSummary(
  events: AggregationEvent[],
  resolve: (key: string) => BarcodeResolution,
  options: SummaryOptions = {},
): SummaryLine[] {
  const skuResolution = options.skuResolution ?? true;
  const locationSwitching = options.locationSwitching ?? false;
  const convert = options.convert ?? passThrough;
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

    const conversion = convert(e.key);
    // An empty converted code is unknown even where barcodes are the items: there is nothing to count by.
    const resolution: BarcodeResolution | null = conversion.empty
      ? { kind: 'unknown', reason: 'conversion_empty' }
      : skuResolution
        ? resolve(conversion.convertedCode)
        : null;
    const baseKey = resolution ? lineKeyFor(resolution, conversion.convertedCode) : `barcode:${conversion.convertedCode}`;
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

    // Corrections scale like scans: the multiplier belongs to the barcode, not the event kind.
    const effective = e.quantity * conversion.multiplier;
    line.quantity += effective;
    const entry = line.barcodes.get(e.key);
    if (entry) {
      entry.effectiveQuantity = (entry.effectiveQuantity ?? 0) + effective;
    } else {
      line.barcodes.set(e.key, {
        barcode: e.key,
        source: resolution?.kind === 'resolved' ? resolution.source : null,
        ruleId: conversion.ruleId,
        convertedCode: conversion.convertedCode,
        multiplier: conversion.multiplier,
        effectiveQuantity: effective,
        warnings: conversion.warnings,
      });
    }
  }

  const cmp = (a: string, b: string) => a.localeCompare(b);
  return [...lines.entries()]
    .map(([lineKey, l]) => ({
      lineKey,
      lineType: l.lineType,
      location: l.location,
      sku: l.sku,
      quantity: l.quantity,
      barcodes: [...l.barcodes.values()].sort((a, b) => (a.barcode < b.barcode ? -1 : a.barcode > b.barcode ? 1 : 0)),
      unknownReason: l.unknownReason,
      baseKey: l.baseKey,
    }))
    .sort((a, b) => (locationSwitching ? cmp(a.location ?? '', b.location ?? '') || cmp(a.baseKey, b.baseKey) : cmp(a.lineKey, b.lineKey)))
    .map(({ baseKey: _baseKey, ...line }) => line);
}
