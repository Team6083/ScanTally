import { z } from 'zod';
import { MAX_SKU_LENGTH } from '../skuFormats';

export const MAX_EVENTS_PER_BATCH = 50;
export const MAX_BODY_BYTES = 64 * 1024;
export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 9999;

export const sessionBody = z.object({
  token: z.string().min(1),
  deviceId: z.string().min(1).max(100),
  scannerName: z.string().min(1).max(40),
  userAgent: z.string().max(500).optional(),
});

export const scanEventInput = z.object({
  id: z.string().uuid(),
  kind: z.enum(['scan', 'void']),
  barcode: z.string().max(200).optional(),
  quantity: z.number().int().optional(),
  voidsEventId: z.string().optional(),
  /** Current location code of the device (jobs with location switching only). */
  location: z.string().max(200).optional(),
  groupId: z.string().uuid().optional(),
  clientScannedAt: z.string().min(1),
});

export const eventsBody = z.object({
  token: z.string().min(1),
  deviceId: z.string().min(1).max(100),
  events: z.array(scanEventInput).min(1).max(MAX_EVENTS_PER_BATCH),
});

export type ScanEventInput = z.infer<typeof scanEventInput>;

/** A scanner typing a SKU for a barcode the job doesn't know: becomes a job mapping. */
export const scannerMappingBody = z.object({
  token: z.string().min(1),
  deviceId: z.string().min(1).max(100),
  barcode: z.string().min(1).max(200),
  sku: z.string().trim().min(1).max(MAX_SKU_LENGTH),
  /** The device's current location (location jobs), so the reply reports the right location x SKU total. */
  location: z.string().max(200).optional(),
});
