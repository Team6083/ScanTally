import { AppError, badRequest } from './errors';
import { getLocationPrefix } from '../db/settings';
import { normalizeBarcode } from '../domain/normalization';
import type { Db } from '../db/client';
import type { JobsTable } from '../db/schema';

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

/** A job whose barcodes are the items (SKU resolution off) has no mappings to manage. */
export function assertSkuResolutionOn(job: Pick<JobsTable, 'sku_resolution'>): void {
  if (job.sku_resolution !== 1) throw new AppError(409, 'sku_resolution_off', 'This job does not resolve barcodes to SKUs');
}
