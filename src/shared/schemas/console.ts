import { z } from 'zod';

export const createJobBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  normalizeUpcEan: z.boolean().optional().default(false),
  // Feature switches: settable on create only (patchJobBody deliberately has none). Defaults are the Receiving count preset.
  skuResolution: z.boolean().optional().default(true),
  locationSwitching: z.boolean().optional().default(false),
  duplicateWarning: z.boolean().optional().default(false),
  quantityInput: z.boolean().optional().default(true),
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
    /** Required when the job switches locations (the route enforces that); ignored otherwise. */
    location: z.string().max(200).optional(),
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

const reasonField = z.string().trim().min(1).max(500).optional();

/** Reason is mandatory only for closed jobs; the route enforces that. */
export const jobMappingCreateBody = mappingCreateBody.extend({
  /** Also write the global mapping (admin only). */
  alsoGlobal: z.boolean().optional().default(false),
  reason: reasonField,
});

export const jobMappingUpdateBody = mappingUpdateBody.extend({ reason: reasonField });

export const jobMappingDeleteBody = z.object({ reason: reasonField });

export const promoteBody = z.object({
  mappingIds: z.array(z.string().min(1)).min(1).max(500),
  conflictResolutions: z.record(z.string(), z.enum(['keep_global', 'replace_global'])).optional().default({}),
});

export const settingsBody = z.object({
  locationPrefix: z.string().max(40),
});
