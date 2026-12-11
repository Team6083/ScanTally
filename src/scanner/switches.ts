/**
 * Pure helpers for the job's feature switches (location codes, local duplicate check), kept apart
 * from app.ts so they are testable. The normalization is the server's own (src/domain).
 */
import { normalizeBarcode } from '../domain/normalization';

export interface JobSwitches {
  normalizeUpcEan: boolean;
  skuResolution: boolean;
  locationSwitching: boolean;
  duplicateWarning: boolean;
  quantityInput: boolean;
  locationPrefix: string;
}

/** The normalized location code when `raw` is one (starts with the prefix, case-sensitive), else null. */
export function parseLocationCode(raw: string, prefix: string): string | null {
  if (prefix.length === 0) return null;
  const n = normalizeBarcode(raw);
  return n.ok && n.norm.startsWith(prefix) ? n.norm : null;
}

/** The job's resolution key of a raw barcode (what the server compares duplicates on); null if it fails normalization. */
export function scanKey(raw: string, normalizeUpcEan: boolean): string | null {
  const n = normalizeBarcode(raw);
  if (!n.ok) return null;
  return normalizeUpcEan ? n.ean : n.norm;
}

/**
 * Resolution keys of the live scans this device knows about. A key stays known until every scan
 * of it is voided or rejected, so an undo of one of two scans keeps the warning for the other.
 */
export class KnownScans {
  private readonly keyById = new Map<string, string>();

  has(key: string): boolean {
    for (const k of this.keyById.values()) if (k === key) return true;
    return false;
  }

  add(id: string, key: string): void {
    this.keyById.set(id, key);
  }

  remove(id: string): void {
    this.keyById.delete(id);
  }
}
