import { Hono, type Context } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, missingRole, notFound, AppError, parseJsonText, readJson } from '../../errors';
import { reauthenticateAndRecheck, requireRole, requireRoleFresh, sessionHasRole } from '../../roleGuard';
import { requireJobAccess } from '../../jobAccess';
import { accessAtLeast, type AccessLevel } from '../../../domain/jobAccess';
import {
  applyJobMappingCsvImport,
  createJobMapping,
  deleteJobMapping,
  getJobMapping,
  DuplicateJobMappingError,
  jobMappingsMatchingKeys,
  getJobMappingsByIds,
  listJobMappings,
  promoteJobMappings,
  updateJobMapping,
  type PromoteAction,
} from '../../../db/jobBarcodeMappings';
import { getMappingByNorm, mappingsMatchingKeys } from '../../../db/barcodeMappings';
import { getLocationPrefix } from '../../../db/settings';
import { convertedBarcodeHints } from '../../../db/conversionPreview';
import { assertSkuResolutionOn, checkMappingBarcode, SCANNER_ACTOR_PREFIX } from '../../mappingBarcode';
import { listDevices } from '../../../db/jobDevices';
import { diffMappingCsv, parseMappingCsv, toCsv, withBom, type MappingCsvDiffRow } from '../../../domain/csv';
import { toEan13 } from '../../../domain/normalization';
import { resolutionKey, resolutionMode } from '../../../domain/resolution';
import {
  jobMappingCreateBody,
  jobMappingDeleteBody,
  jobMappingUpdateBody,
  promoteBody,
} from '../../../shared/schemas/console';
import type { JobBarcodeMappingsTable, JobsTable } from '../../../db/schema';
import type { Db } from '../../../db/client';

/**
 * Writes follow the job's lifecycle: editors of the job may edit while it is open or paused; once
 * it is closed, editing is a correction, which needs an admin, a reason, and a fresh IdP check.
 * Reads need viewer access to the job, regardless of status.
 */
function assertCanWrite(c: Context<AppBindings>, job: JobsTable, access: AccessLevel): void {
  assertSkuResolutionOn(job);
  if (job.status === 'closed') {
    if (!sessionHasRole(c, 'admin')) throw missingRole('Requires the admin role');
  } else if (!accessAtLeast(access, 'editor')) {
    throw forbidden('Requires editor access to this job');
  }
}

async function confirmWrite(
  c: Context<AppBindings>,
  job: JobsTable,
  reason: string | undefined,
  options: { alsoGlobal?: boolean } = {},
): Promise<string | null> {
  const closed = job.status === 'closed';
  if (closed && !reason) throw badRequest('reason_required', 'A reason is required to change the mappings of a closed job');
  if (options.alsoGlobal && !sessionHasRole(c, 'admin')) throw missingRole('Adding to the global mappings requires the admin role');
  // Closed-job corrections and anything touching the global table are high-risk operations.
  if (closed || options.alsoGlobal) await reauthenticateAndRecheck(c, 'admin');
  return reason ?? null;
}

async function dto(db: Db, job: JobsTable, rows: JobBarcodeMappingsTable[]) {
  // Which global mappings each job mapping shadows, compared on the column this job resolves by.
  const mode = resolutionMode(job.normalize_upc_ean === 1);
  const keyOf = (m: { barcode_norm: string; barcode_ean: string }) => (mode === 'ean' ? m.barcode_ean : m.barcode_norm);
  const [globals, devices] = await Promise.all([
    mappingsMatchingKeys(db, mode, [...new Set(rows.map(keyOf))]),
    rows.some((m) => m.created_by_sub.startsWith(SCANNER_ACTOR_PREFIX)) ? listDevices(db, job.id) : Promise.resolve([]),
  ]);
  const deviceName = new Map(devices.map((d) => [d.device_id, d.scanner_name]));
  const scannerOf = (sub: string) => {
    if (!sub.startsWith(SCANNER_ACTOR_PREFIX)) return null;
    const deviceId = sub.slice(SCANNER_ACTOR_PREFIX.length);
    return { deviceId, scannerName: deviceName.get(deviceId) ?? null };
  };
  return rows.map((m) => ({
    id: m.id,
    jobId: m.job_id,
    barcodeNorm: m.barcode_norm,
    barcodeEan: m.barcode_ean,
    sku: m.sku,
    note: m.note,
    createdBySub: m.created_by_sub,
    /** Set when a scanner added the mapping; scannerName is the device's current name in this job. */
    createdByScanner: scannerOf(m.created_by_sub),
    createdAt: m.created_at,
    updatedAt: m.updated_at,
    promotedAt: m.promoted_at,
    overridesGlobal: globals.filter((g) => keyOf(g) === keyOf(m)).map((g) => ({ id: g.id, sku: g.sku })),
  }));
}

export const jobMappingsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const rows = await listJobMappings(db, job.id, c.req.query('search') || undefined);
    return c.json({ mappings: await dto(db, job, rows) });
  })
  .post('/', requireRole('member'), async (c) => {
    const db = c.get('db');
    const { job, access } = await requireJobAccess(c, c.req.param('id'), 'viewer');
    assertCanWrite(c, job, access);
    const body = jobMappingCreateBody.parse(await readJson(c));
    const barcodeNorm = await checkMappingBarcode(db, body.barcode);
    // Compare on the column this job resolves by: in a UPC/EAN job the UPC-A and EAN-13 spellings
    // of one barcode are the same barcode, so mapping both would make the job layer ambiguous.
    const mode = resolutionMode(job.normalize_upc_ean === 1);
    const key = resolutionKey(mode, barcodeNorm, toEan13(barcodeNorm));
    if ((await jobMappingsMatchingKeys(db, job.id, mode, [key])).length > 0) {
      throw badRequest('duplicate_mapping', 'This job already has a mapping for this barcode');
    }

    let globalExists = false;
    if (body.alsoGlobal) {
      if (!sessionHasRole(c, 'admin')) throw missingRole('Adding to the global mappings requires the admin role');
      const global = await getMappingByNorm(db, barcodeNorm);
      if (global && global.sku !== body.sku) {
        throw new AppError(409, 'global_mapping_exists', `A global mapping for this barcode already points to ${global.sku}`);
      }
      globalExists = global !== undefined;
    }
    const reason = await confirmWrite(c, job, body.reason, { alsoGlobal: body.alsoGlobal });

    const session = c.get('session');
    if (!session) throw forbidden();
    let id: string;
    try {
      id = await createJobMapping(c.env.DB, db, {
        jobId: job.id,
        barcodeNorm,
        sku: body.sku,
        note: body.note ?? null,
        createdBySub: session.sub,
        reason,
        now: new Date().toISOString(),
        alsoGlobal: body.alsoGlobal,
        globalExists,
        mode,
      });
    } catch (err) {
      // Lost a race with another save of the same barcode (or its other spelling).
      if (err instanceof DuplicateJobMappingError) {
        throw badRequest('duplicate_mapping', 'This job already has a mapping for this barcode');
      }
      throw err;
    }
    const hints = await convertedBarcodeHints(db, job.normalize_upc_ean === 1, [barcodeNorm]);
    return c.json({ id, convertedBarcode: hints.get(barcodeNorm) ?? null }, 201);
  })
  .post('/import', requireRole('member'), async (c) => {
    const db = c.get('db');
    const { job, access } = await requireJobAccess(c, c.req.param('id'), 'viewer');
    assertCanWrite(c, job, access);
    const dryRun = c.req.query('dryRun') !== 'false';
    const text = await c.req.text();
    const parsed = parseMappingCsv(text);
    if (parsed.error) throw badRequest('invalid_csv', 'Missing required header row (barcode,sku[,note])');

    const [existing, locationPrefix] = await Promise.all([listJobMappings(db, job.id), getLocationPrefix(db)]);
    const mode = resolutionMode(job.normalize_upc_ean === 1);
    let diff = diffMappingCsv(
      parsed.rows,
      existing.map((m) => ({ barcodeNorm: m.barcode_norm, sku: m.sku, note: m.note })),
      locationPrefix,
      mode,
    );
    if (dryRun) {
      const hints = await convertedBarcodeHints(db, job.normalize_upc_ean === 1, diff.flatMap((r) => ('barcodeNorm' in r ? [r.barcodeNorm] : [])));
      return c.json({ diff: diff.map((r) => ('barcodeNorm' in r ? { ...r, convertedBarcode: hints.get(r.barcodeNorm) ?? null } : r)) });
    }

    const reason = await confirmWrite(c, job, c.req.query('reason')?.trim() || undefined);
    const session = c.get('session');
    if (!session) throw forbidden();
    const skipped = await applyJobMappingCsvImport(
      c.env.DB,
      db,
      job.id,
      diff,
      new Map(existing.map((m) => [m.barcode_norm, m.id])),
      session.sub,
      reason,
      new Date().toISOString(),
      mode,
    );
    // Adds that lost a race since the preview were not written; report them as rejected, with the
    // barcode as typed in the file.
    const rawBarcode = new Map(parsed.rows.map((r) => [r.rowNumber, r.barcode]));
    diff = diff.map((row): MappingCsvDiffRow =>
      row.status === 'add' && skipped.has(row.rowNumber)
        ? { status: 'rejected', rowNumber: row.rowNumber, barcode: rawBarcode.get(row.rowNumber) ?? row.barcodeNorm, reason: 'duplicate_barcode' }
        : row,
    );
    return c.json({ diff });
  })
  .get('/export.csv', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const rows = await listJobMappings(db, job.id);
    const csv = withBom(toCsv([['barcode', 'sku', 'note'], ...rows.map((m) => [m.barcode_norm, m.sku, m.note ?? ''])]));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="job-${job.id}-mappings.csv"`);
    return c.body(csv);
  })
  .post('/promote', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'owner')).job;
    assertSkuResolutionOn(job);
    const body = promoteBody.parse(await readJson(c));

    const mappings = await getJobMappingsByIds(db, job.id, body.mappingIds);
    if (mappings.length !== new Set(body.mappingIds).size) throw notFound('Mapping not found');

    const prefix = await getLocationPrefix(db);
    const reserved = mappings.find((m) => prefix.length > 0 && m.barcode_norm.startsWith(prefix));
    if (reserved) throw badRequest('location_prefix', `${reserved.barcode_norm} uses the reserved location prefix`);

    const actions: PromoteAction[] = [];
    const conflicts: Array<{ mappingId: string; barcodeNorm: string; jobSku: string; globalSku: string; globalMappingId: string }> = [];
    for (const mapping of mappings) {
      const global = await getMappingByNorm(db, mapping.barcode_norm);
      if (!global) {
        actions.push({ kind: 'add', mapping });
      } else if (global.sku === mapping.sku) {
        actions.push({ kind: 'same', mapping });
      } else {
        const choice = body.conflictResolutions[mapping.id];
        if (choice === 'replace_global') actions.push({ kind: 'replace', mapping, global });
        else if (choice === 'keep_global') actions.push({ kind: 'keep', mapping });
        else {
          conflicts.push({
            mappingId: mapping.id,
            barcodeNorm: mapping.barcode_norm,
            jobSku: mapping.sku,
            globalSku: global.sku,
            globalMappingId: global.id,
          });
        }
      }
    }
    // Nothing is written until every conflict has an explicit decision.
    if (conflicts.length > 0) {
      throw new AppError(409, 'promote_conflict', 'Some mappings conflict with existing global mappings', { conflicts });
    }

    const session = c.get('session');
    if (!session) throw forbidden();
    await promoteJobMappings(c.env.DB, db, job.id, actions, session.sub, null, new Date().toISOString());

    const outcome = { add: 'added', replace: 'replaced', same: 'already_global', keep: 'kept_global' } as const;
    return c.json({
      results: actions.map((a) => ({ mappingId: a.mapping.id, barcodeNorm: a.mapping.barcode_norm, outcome: outcome[a.kind] })),
    });
  })
  .patch('/:mappingId', requireRole('member'), async (c) => {
    const db = c.get('db');
    const { job, access } = await requireJobAccess(c, c.req.param('id'), 'viewer');
    assertCanWrite(c, job, access);
    const existing = await getJobMapping(db, job.id, c.req.param('mappingId'));
    if (!existing) throw notFound('Mapping not found');
    const { reason: bodyReason, ...changes } = jobMappingUpdateBody.parse(await readJson(c));
    const reason = await confirmWrite(c, job, bodyReason);
    const session = c.get('session');
    if (!session) throw forbidden();
    await updateJobMapping(c.env.DB, db, job.id, existing.id, changes, session.sub, reason, new Date().toISOString());
    const hints = await convertedBarcodeHints(db, job.normalize_upc_ean === 1, [existing.barcode_norm]);
    return c.json({ ok: true, convertedBarcode: hints.get(existing.barcode_norm) ?? null });
  })
  .delete('/:mappingId', requireRole('member'), async (c) => {
    const db = c.get('db');
    const { job, access } = await requireJobAccess(c, c.req.param('id'), 'viewer');
    assertCanWrite(c, job, access);
    const existing = await getJobMapping(db, job.id, c.req.param('mappingId'));
    if (!existing) throw notFound('Mapping not found');
    // DELETE bodies are optional; the reason may also come as ?reason=.
    const text = await c.req.text();
    const bodyReason = text ? jobMappingDeleteBody.parse(parseJsonText(text)).reason : undefined;
    const reason = await confirmWrite(c, job, bodyReason ?? (c.req.query('reason')?.trim() || undefined));
    const session = c.get('session');
    if (!session) throw forbidden();
    await deleteJobMapping(c.env.DB, db, job.id, existing.id, session.sub, reason, new Date().toISOString());
    return c.json({ ok: true });
  });
