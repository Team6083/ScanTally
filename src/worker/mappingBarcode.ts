import { badRequest } from './errors';
import { getLocationPrefix } from '../db/settings';
import { normalizeBarcode } from '../domain/normalization';
import type { Db } from '../db/client';

/** `created_by_sub` / change-log actor of a mapping a scanner set: this prefix, then the device id. */
export const SCANNER_ACTOR_PREFIX = 'scanner:';

/** Normalizes a barcode about to get a mapping, refusing ones that fail normalization or use the reserved location prefix. */
export async function checkMappingBarcode(db: Db, barcode: string): Promise<string> {
  const normalized = normalizeBarcode(barcode);
  if (!normalized.ok) throw badRequest('invalid_barcode', 'Barcode failed normalization');
  const prefix = await getLocationPrefix(db);
  if (prefix.length > 0 && normalized.norm.startsWith(prefix)) {
    throw badRequest('location_prefix', 'Barcode uses the reserved location prefix');
  }
  return normalized.norm;
}
