import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type { AppBindings } from '../app-context';
import { requireApiRole, restrictUserCallers } from '../externalAuth';
import { notFound, unauthorized } from '../errors';
import { getJob, listJobsForExternalApi } from '../../db/jobs';
import { computeLiveSummary } from '../../db/summary';
import { frozenLineToSummary, getFrozenLines } from '../../db/jobResultLines';
import { listEventsPaged } from '../../db/scanEvents';
import { listTombstonesSince } from '../../db/jobTombstones';
import { listMappingsUpdatedSince } from '../../db/barcodeMappings';
import { listJobMappings } from '../../db/jobBarcodeMappings';
import { listSkuRefs } from '../../db/skuRefs';
import { listGlobalRuleRows } from '../../db/conversionRules';
import { loadEventConversion } from '../../db/conversionPreview';
import { listChangesAfter } from '../../db/changeLogQueries';
import type { JobsTable } from '../../db/schema';
import { getShareLevel } from '../../db/jobShares';
import { accessAtLeast, resolveAccess } from '../../domain/jobAccess';
import type { Context } from 'hono';

const errorSchema = z
  .object({
    error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }),
  })
  .openapi('Error');

const jobSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.enum(['open', 'paused', 'closed']),
    normalizeUpcEan: z.boolean(),
    skuResolution: z.boolean().describe('false: the barcode is the item and summary lines have lineType "barcode"'),
    locationSwitching: z.boolean().describe('true: summary lines are grouped by location and events carry a location'),
    duplicateWarning: z.boolean().describe('true: the scanner warns about a barcode already scanned in the job (informational; every scan is still recorded)'),
    quantityInput: z.boolean().describe('false: every scan counts as 1'),
    archived: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    closedAt: z.string().nullable(),
  })
  .openapi('Job');

const resolutionSourceSchema = z.enum(['job_mapping', 'global_mapping', 'sku_ref']).openapi('ResolutionSource');

const summaryBarcodeSchema = z
  .object({
    barcode: z.string().describe('The key as scanned, before any conversion rule'),
    source: resolutionSourceSchema.nullable(),
    ruleId: z.string().nullable().describe('Conversion rule that matched this barcode; null when none did'),
    convertedCode: z.string().describe('What resolution ran on: the barcode after conversion'),
    multiplier: z.number().int().describe('Quantity multiplier taken from the barcode by the conversion rule (1 without one)'),
    effectiveQuantity: z
      .number()
      .nullable()
      .describe('This barcode\'s contribution to the line (quantity x multiplier). Null for a line frozen before conversion rules that has several barcodes'),
    warnings: z.array(z.enum(['invalid_multiplier'])).describe('invalid_multiplier: the rule produced a multiplier outside 1-9999, so 1 was used'),
  })
  .openapi('SummaryBarcode');

const summaryLineSchema = z
  .object({
    lineKey: z.string(),
    lineType: z.enum(['sku', 'unknown', 'barcode']).describe('"barcode" lines (one per barcode) appear only in jobs with skuResolution false'),
    location: z.string().nullable().describe('Location code of a location x line row; null unless the job has locationSwitching'),
    sku: z.string().nullable(),
    displayName: z.string(),
    quantity: z.number().describe('Effective total: each scan quantity times its conversion multiplier'),
    barcodes: z.array(summaryBarcodeSchema),
    unknownReason: z.enum(['unmapped', 'ambiguous', 'conversion_empty']).nullable().describe('conversion_empty: a conversion rule rewrote the barcode to an empty code'),
  })
  .openapi('SummaryLine');

const eventSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['scan', 'void', 'correction']),
    barcodeRaw: z.string(),
    barcodeNorm: z.string(),
    barcodeEan: z.string(),
    quantity: z.number().nullable(),
    voidsEventId: z.string().nullable(),
    deviceId: z.string().nullable(),
    scannerName: z.string().nullable(),
    actorSub: z.string().nullable(),
    actorName: z.string().nullable(),
    reason: z.string().nullable(),
    clientScannedAt: z.string(),
    serverReceivedAt: z.string(),
    late: z.boolean(),
    lateDecision: z.enum(['accepted', 'rejected']).nullable(),
    location: z.string().nullable().describe('Location code the event was recorded at; null unless the job has locationSwitching'),
    convertedCode: z
      .string()
      .describe('The barcode after conversion (what resolution ran on). Closed jobs: the frozen value when this barcode is in the frozen result, otherwise computed with the current rules. Open and paused jobs: current rules'),
    ruleId: z.string().nullable().describe('Conversion rule that matched; null when none did'),
    multiplier: z.number().int().describe('Quantity multiplier taken from the barcode (1 without a rule)'),
    effectiveQuantity: z.number().nullable().describe('quantity x multiplier; null for void events'),
    warnings: z.array(z.enum(['invalid_multiplier'])),
  })
  .openapi('ScanEvent');

const conversionRuleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    pattern: z.string().describe('JavaScript regular expression matched against the whole scanned barcode (use ^ and $ to anchor)'),
    caseInsensitive: z.boolean(),
    codeTemplate: z.string().describe('Converted code; supports $1..$99, $<name> and $$'),
    qtyTemplate: z.string().nullable().describe('Template for the quantity multiplier (integer 1-9999); null or empty result means 1'),
    outputCase: z.enum(['none', 'upper', 'lower']).describe('Case forced on the converted code when the rule matches: none keeps the case the scan gave the template'),
    enabled: z.boolean(),
    position: z.number().describe('Rules are tried in ascending position order and the first enabled match wins'),
    updatedAt: z.string(),
  })
  .openapi('ConversionRule');

const mappingSchema = z
  .object({
    id: z.string(),
    barcodeNorm: z.string(),
    barcodeEan: z.string(),
    sku: z.string(),
    note: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Mapping');

const jobMappingSchema = mappingSchema
  .extend({ jobId: z.string(), promotedAt: z.string().nullable() })
  .openapi('JobMapping');

const skuSchema = z.object({ sku: z.string(), name: z.string(), importedAt: z.string() }).openapi('Sku');

const changeSchema = z
  .object({
    seq: z.number(),
    entityType: z.enum(['job', 'mapping', 'job_mapping', 'sku_ref', 'conversion_rule']),
    entityId: z.string(),
    jobId: z.string().nullable(),
    change: z.enum([
      'created',
      'updated',
      'status_changed',
      'events_appended',
      'corrected',
      'refrozen',
      'archived',
      'unarchived',
      'deleted',
      'promoted',
    ]),
    actor: z.string(),
    at: z.string(),
  })
  .openapi('Change');

const deletionSchema = z.object({ jobId: z.string(), name: z.string(), deletedAt: z.string(), deletedBySub: z.string() }).openapi('Deletion');

function jobDto(job: JobsTable) {
  return {
    id: job.id,
    name: job.name,
    description: job.description,
    status: job.status,
    normalizeUpcEan: job.normalize_upc_ean === 1,
    skuResolution: job.sku_resolution === 1,
    locationSwitching: job.location_switching === 1,
    duplicateWarning: job.duplicate_warning === 1,
    quantityInput: job.quantity_input === 1,
    archived: job.archived === 1,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    closedAt: job.closed_at,
  };
}

const authResponses = {
  401: { content: { 'application/json': { schema: errorSchema } }, description: 'Missing or invalid bearer token' },
  403: { content: { 'application/json': { schema: errorSchema } }, description: 'Missing the required role, or (for a person\'s token) an endpoint that needs an API read role' },
};

const listJobsRoute = createRoute({
  method: 'get',
  path: '/jobs',
  description:
    'Service callers (API read role) see every job. A person\'s own access token (member or admin, no API read role) lists only the jobs that person can see: their own, those shared with them, those with general access, and every job for admins.',
  request: {
    query: z.object({
      status: z.enum(['open', 'paused', 'closed']).optional(),
      updatedSince: z.string().optional(),
      includeArchived: z.enum(['true', 'false']).optional(),
      cursor: z.string().optional(),
      limit: z.string().optional(),
    }),
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ jobs: z.array(jobSchema), nextCursor: z.string().nullable() }) } },
      description: 'Jobs ordered by updatedAt',
    },
    ...authResponses,
  },
});

const getJobRoute = createRoute({
  method: 'get',
  path: '/jobs/{id}',
  description:
    'Service callers read any job. A person\'s own access token needs at least viewer access to the job; without it the answer is 404, the same as for a missing job.',
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ job: jobSchema }) } }, description: 'Job metadata' },
    404: { content: { 'application/json': { schema: errorSchema } }, description: 'Job not found' },
    ...authResponses,
  },
});

const getSummaryRoute = createRoute({
  method: 'get',
  path: '/jobs/{id}/summary',
  description:
    'Service callers read any job. A person\'s own access token needs at least viewer access to the job; without it the answer is 404, the same as for a missing job.',
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ frozen: z.boolean(), lines: z.array(summaryLineSchema) }) } },
      description: 'Per-SKU, per-barcode and unknown lines (per location when the job has locationSwitching); each barcode carries the layer that resolved it',
    },
    404: { content: { 'application/json': { schema: errorSchema } }, description: 'Job not found' },
    ...authResponses,
  },
});

const getJobMappingsRoute = createRoute({
  method: 'get',
  path: '/jobs/{id}/mappings',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ mappings: z.array(jobMappingSchema) }) } },
      description: 'Mappings that apply only to this job (they override the global mappings)',
    },
    404: { content: { 'application/json': { schema: errorSchema } }, description: 'Job not found' },
    ...authResponses,
  },
});

const getEventsRoute = createRoute({
  method: 'get',
  path: '/jobs/{id}/events',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  request: {
    params: z.object({ id: z.string() }),
    query: z.object({ cursor: z.string().optional(), limit: z.string().optional() }),
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ events: z.array(eventSchema), nextCursor: z.string().nullable() }) } },
      description: 'Raw events in server_received_at order',
    },
    404: { content: { 'application/json': { schema: errorSchema } }, description: 'Job not found' },
    ...authResponses,
  },
});

const getConversionRulesRoute = createRoute({
  method: 'get',
  path: '/conversion-rules',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ rules: z.array(conversionRuleSchema) }) } },
      description: 'Global conversion rules in the order they are applied (disabled rules included)',
    },
    ...authResponses,
  },
});

const getDeletionsRoute = createRoute({
  method: 'get',
  path: '/deletions',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  request: { query: z.object({ since: z.string().optional() }) },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ deletions: z.array(deletionSchema) }) } }, description: 'Tombstones' },
    ...authResponses,
  },
});

const getMappingsRoute = createRoute({
  method: 'get',
  path: '/mappings',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  request: { query: z.object({ updatedSince: z.string().optional(), cursor: z.string().optional(), limit: z.string().optional() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ mappings: z.array(mappingSchema), nextCursor: z.string().nullable() }) } },
      description: 'Global barcode mappings',
    },
    ...authResponses,
  },
});

const getSkusRoute = createRoute({
  method: 'get',
  path: '/skus',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  responses: {
    200: { content: { 'application/json': { schema: z.object({ skus: z.array(skuSchema) }) } }, description: 'SKU reference list' },
    ...authResponses,
  },
});

const getChangesRoute = createRoute({
  method: 'get',
  path: '/changes',
  description:
    'Needs an API read role; a person\'s own access token gets 403.',
  request: { query: z.object({ afterSeq: z.string().optional(), limit: z.string().optional() }) },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ changes: z.array(changeSchema) }) } }, description: 'Raw change_log feed' },
    ...authResponses,
  },
});

// A failed query validation is thrown so it leaves through handleError in the standard error format.
const externalApp = new OpenAPIHono<AppBindings>({
  defaultHook: (result) => {
    if (!result.success) throw result.error;
  },
});
externalApp.use('*', requireApiRole);
externalApp.use('*', restrictUserCallers);

/** The resolved caller; fails closed (401) if the auth middleware did not set one. */
function requireCaller(c: Context<AppBindings>) {
  const caller = c.get('apiCaller');
  if (!caller) throw unauthorized('Not authenticated');
  return caller;
}

/**
 * The job, if this caller may read it. Service callers read every job. A user caller needs viewer
 * access or more (admins act as owner); without it the answer is the same 404 as for a missing job.
 */
async function readableJob(c: Context<AppBindings>, id: string): Promise<JobsTable> {
  const db = c.get('db');
  const job = await getJob(db, id);
  if (!job) throw notFound('Job not found');
  const caller = requireCaller(c);
  if (caller.kind !== 'service') {
    const access = resolveAccess({
      isAdmin: caller.isAdmin,
      isOwner: job.owner_sub === caller.sub,
      generalAccess: job.general_access,
      shareLevel: await getShareLevel(db, job.id, caller.sub),
    });
    if (!accessAtLeast(access, 'viewer')) throw notFound('Job not found');
  }
  return job;
}

export const externalRoutes = externalApp
  .openapi(listJobsRoute, async (c) => {
    const q = c.req.valid('query');
    const caller = requireCaller(c);
    const limit = Math.min(Number(q.limit ?? '200') || 200, 200);
    const { rows, nextCursor } = await listJobsForExternalApi(c.get('db'), {
      status: q.status,
      updatedSince: q.updatedSince,
      includeArchived: q.includeArchived === 'true',
      cursor: q.cursor,
      limit,
      viewer: caller.kind === 'service' ? undefined : { sub: caller.sub, isAdmin: caller.isAdmin },
    });
    return c.json({ jobs: rows.map(jobDto), nextCursor }, 200);
  })
  .openapi(getJobRoute, async (c) => {
    const { id } = c.req.valid('param');
    const job = await readableJob(c, id);
    return c.json({ job: jobDto(job) }, 200);
  })
  .openapi(getSummaryRoute, async (c) => {
    const { id } = c.req.valid('param');
    const db = c.get('db');
    const job = await readableJob(c, id);
    const lines =
      job.status === 'closed'
        ? (await getFrozenLines(db, job.id)).map(frozenLineToSummary)
        : await computeLiveSummary(db, job);
    return c.json({ frozen: job.status === 'closed', lines }, 200);
  })
  .openapi(getJobMappingsRoute, async (c) => {
    const { id } = c.req.valid('param');
    const db = c.get('db');
    const job = await getJob(db, id);
    if (!job) throw notFound('Job not found');
    const rows = await listJobMappings(db, job.id);
    return c.json({
      mappings: rows.map((m) => ({
        id: m.id,
        jobId: m.job_id,
        barcodeNorm: m.barcode_norm,
        barcodeEan: m.barcode_ean,
        sku: m.sku,
        note: m.note,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
        promotedAt: m.promoted_at,
      })),
    }, 200);
  })
  .openapi(getEventsRoute, async (c) => {
    const { id } = c.req.valid('param');
    const q = c.req.valid('query');
    const db = c.get('db');
    const job = await getJob(db, id);
    if (!job) throw notFound('Job not found');
    const limit = Math.min(Number(q.limit ?? '1000') || 1000, 1000);
    const { events, nextCursor } = await listEventsPaged(db, job.id, { cursor: q.cursor, limit });
    const conversionOf = await loadEventConversion(db, job);
    return c.json({
      events: events.map((e) => ({
        ...conversionOf(e),
        id: e.id,
        kind: e.kind,
        barcodeRaw: e.barcode_raw,
        barcodeNorm: e.barcode_norm,
        barcodeEan: e.barcode_ean,
        quantity: e.quantity,
        voidsEventId: e.voids_event_id,
        deviceId: e.device_id,
        scannerName: e.scanner_name,
        actorSub: e.actor_sub,
        actorName: e.actor_name,
        reason: e.reason,
        clientScannedAt: e.client_scanned_at,
        serverReceivedAt: e.server_received_at,
        late: e.late === 1,
        lateDecision: e.late_decision,
        location: e.location,
      })),
      nextCursor,
    }, 200);
  })
  .openapi(getConversionRulesRoute, async (c) => {
    const rows = await listGlobalRuleRows(c.get('db'));
    return c.json({
      rules: rows.map((r) => ({
        id: r.id,
        name: r.name,
        pattern: r.pattern,
        caseInsensitive: r.case_insensitive === 1,
        codeTemplate: r.code_template,
        qtyTemplate: r.qty_template,
        outputCase: r.output_case,
        enabled: r.enabled === 1,
        position: r.position,
        updatedAt: r.updated_at,
      })),
    }, 200);
  })
  .openapi(getDeletionsRoute, async (c) => {
    const { since } = c.req.valid('query');
    const rows = await listTombstonesSince(c.get('db'), since);
    return c.json({
      deletions: rows.map((r) => ({ jobId: r.job_id, name: r.name, deletedAt: r.deleted_at, deletedBySub: r.deleted_by_sub })),
    }, 200);
  })
  .openapi(getMappingsRoute, async (c) => {
    const q = c.req.valid('query');
    const limit = Math.min(Number(q.limit ?? '200') || 200, 200);
    const { rows, nextCursor } = await listMappingsUpdatedSince(c.get('db'), q.updatedSince, q.cursor, limit);
    return c.json({
      mappings: rows.map((m) => ({
        id: m.id,
        barcodeNorm: m.barcode_norm,
        barcodeEan: m.barcode_ean,
        sku: m.sku,
        note: m.note,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      })),
      nextCursor,
    }, 200);
  })
  .openapi(getSkusRoute, async (c) => {
    const rows = await listSkuRefs(c.get('db'));
    return c.json({ skus: rows.map((r) => ({ sku: r.sku, name: r.name, importedAt: r.imported_at })) }, 200);
  })
  .openapi(getChangesRoute, async (c) => {
    const q = c.req.valid('query');
    const afterSeq = Number(q.afterSeq ?? '0') || 0;
    const limit = Math.min(Number(q.limit ?? '200') || 200, 1000);
    const rows = await listChangesAfter(c.get('db'), afterSeq, limit);
    return c.json({
      changes: rows.map((r) => ({
        seq: r.seq,
        entityType: r.entity_type,
        entityId: r.entity_id,
        jobId: r.job_id,
        change: r.change,
        actor: r.actor,
        at: r.at,
      })),
    }, 200);
  });
