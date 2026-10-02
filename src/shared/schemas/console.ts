import { z } from 'zod';

export const createJobBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  normalizeUpcEan: z.boolean().optional().default(false),
});

export const patchJobBody = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  normalizeUpcEan: z.boolean().optional(),
});

export const lateDecisionsBody = z.object({
  eventIds: z.array(z.string().uuid()).min(1).max(500),
  decision: z.enum(['accepted', 'rejected']),
});

export const correctionBody = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('correction'),
    barcode: z.string().min(1).max(200),
    quantity: z.number().int().refine((v) => v !== 0, 'quantity must be non-zero'),
    reason: z.string().min(1).max(500),
  }),
  z.object({
    kind: z.literal('void'),
    eventId: z.string().uuid(),
    reason: z.string().min(1).max(500),
  }),
]);

export const deleteJobBody = z.object({ confirmName: z.string().min(1) });

export const mappingCreateBody = z.object({
  barcode: z.string().min(1).max(200),
  sku: z.string().min(1).max(100),
  note: z.string().max(500).optional(),
});

export const mappingUpdateBody = z.object({
  sku: z.string().min(1).max(100).optional(),
  note: z.string().max(500).nullable().optional(),
});

export const settingsBody = z.object({
  locationPrefix: z.string().max(40),
});
