import { Hono, type Context } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, invalidTransition, missingRole, notFound, readJson } from '../../errors';
import { reauthenticateAndRecheck, requireRole, requireRoleFresh, sessionHasRole } from '../../roleGuard';
import { jobDtoOf, jobDtos } from './helpers';
import { requireJobAccess, requireJobAccessFresh } from '../../jobAccess';
import { jobMappingsRoutes } from './jobMappings';
import { jobSharesRoutes } from './jobShares';
import type { Db } from '../../../db/client';
import type { JobsTable } from '../../../db/schema';
import {
  getJob,
  createJob,
  deleteJobCascade,
  listJobs,
  regenerateToken,
  setJobArchived,
  setJobStatus,
  updateJobMeta,
} from '../../../db/jobs';
import { listDevices, revokeDevice } from '../../../db/jobDevices';
import {
  applyLateDecisions,
  countEventsByDevice,
  insertScanEvents,
  listAllEvents,
  listEventsPaged,
  listLateUndecidedEvents,
} from '../../../db/scanEvents';
import { computeLiveSummary } from '../../../db/summary';
import { frozenLineToSummary, getFrozenLines } from '../../../db/jobResultLines';
import { closeAndFreeze, refreeze } from '../../../db/freeze';
import { listJobChangesAfter } from '../../../db/changeLogQueries';
import { getLocationPrefix } from '../../../db/settings';
import { decryptToken } from '../../../auth/scannerToken';
import { loadEventConversion } from '../../../db/conversionPreview';
import { accessAtLeast } from '../../../domain/jobAccess';
import { checkStatusTransition, lateDecisionRequiredRole } from '../../../domain/lifecycle';
import { normalizeBarcode } from '../../../domain/normalization';
import { toCsv, withBom } from '../../../domain/csv';
import { createJobBody, patchJobBody, lateDecisionsBody, correctionBody, deleteJobBody } from '../../../shared/schemas/console';

export const jobsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const status = c.req.query('status');
    const archived = c.req.query('archived');
    const search = c.req.query('search');
    const scope = c.req.query('scope');
    const session = c.get('session');
    if (!session) throw forbidden();
    const db = c.get('db');
    const jobs = await listJobs(
      db,
      {
        status: status === 'open' || status === 'paused' || status === 'closed' ? status : undefined,
        archived: archived === 'true',
        search: search || undefined,
        scope: scope === 'mine' || scope === 'shared' ? scope : 'all',
      },
      { sub: session.sub, isAdmin: sessionHasRole(c, 'admin') },
    );
    const dtos = await jobDtos(c, jobs);
    const withTotals = await Promise.all(
      jobs.map(async (job, i) => {
        const lines =
          job.status === 'closed'
            ? (await getFrozenLines(db, job.id)).map(frozenLineToSummary)
            : await computeLiveSummary(db, job);
        const totalUnits = lines.reduce((sum, l) => sum + l.quantity, 0);
        const unknownCount = lines.filter((l) => l.lineType === 'unknown').length;
        return { ...dtos[i]!, totalUnits, unknownCount };
      }),
    );
    return c.json({ jobs: withTotals });
  })
  .post('/', requireRole('member'), async (c) => {
    const body = createJobBody.parse(await readJson(c));
    const session = c.get('session');
    if (!session) throw forbidden();
    // Location codes are told apart by the global prefix, so switching on needs one.
    if (body.locationSwitching && (await getLocationPrefix(c.get('db'))).length === 0) {
      throw badRequest('location_prefix_unset', 'Set a location prefix in the settings before using location switching');
    }
    const now = new Date().toISOString();
    const { job, token } = await createJob(c.env.DB, c.get('db'), {
      name: body.name,
      description: body.description ?? null,
      normalizeUpcEan: body.normalizeUpcEan,
      skuResolution: body.skuResolution,
      locationSwitching: body.locationSwitching,
      duplicateWarning: body.duplicateWarning,
      quantityInput: body.quantityInput,
      createdBySub: session.sub,
      createdByName: session.name,
      tokenEncKey: c.env.TOKEN_ENC_KEY,
      now,
    });
    const joinUrl = new URL(`/s/${token}`, c.env.PUBLIC_BASE_URL).toString();
    return c.json({ job: await jobDtoOf(c, job), joinUrl }, 201);
  })
  .route('/:id/mappings', jobMappingsRoutes)
  .route('/:id', jobSharesRoutes)
  .get('/:id', requireRole('member'), async (c) => {
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    return c.json({ job: await jobDtoOf(c, job) });
  })
  .patch('/:id', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    const body = patchJobBody.parse(await readJson(c));
    if (body.normalizeUpcEan !== undefined && job.status === 'closed') {
      throw invalidTransition('Cannot change normalization switch on a closed job');
    }
    const session = c.get('session');
    if (!session) throw forbidden();
    await updateJobMeta(
      c.env.DB,
      db,
      job.id,
      { name: body.name, description: body.description, normalizeUpcEan: body.normalizeUpcEan },
      session.sub,
      new Date().toISOString(),
    );
    return c.json({ job: await jobDtoOf(c, await requireJobById(db, job.id)) });
  })
  .post('/:id/pause', requireRole('member'), (c) => transitionStatus(c, 'pause', 'paused'))
  .post('/:id/resume', requireRole('member'), (c) => transitionStatus(c, 'resume', 'open'))
  .post('/:id/close', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    const check = checkStatusTransition('close', job.status);
    if (!check.ok) throw invalidTransition();
    const session = c.get('session');
    if (!session) throw forbidden();

    const lines = await computeLiveSummary(db, job);
    const now = new Date().toISOString();
    await closeAndFreeze(c.env.DB, db, job.id, lines, session.sub, now);
    return c.json({ job: await jobDtoOf(c, await requireJobById(db, job.id)) });
  })
  .post('/:id/regenerate-token', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    const check = checkStatusTransition('regenerateToken', job.status);
    if (!check.ok) throw invalidTransition();
    const session = c.get('session');
    if (!session) throw forbidden();

    const { token } = await regenerateToken(c.env.DB, db, job, c.env.TOKEN_ENC_KEY, session.sub, new Date().toISOString());
    const joinUrl = new URL(`/s/${token}`, c.env.PUBLIC_BASE_URL).toString();
    return c.json({ joinUrl });
  })
  .get('/:id/qr', requireRole('member'), async (c) => {
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    const token = await decryptToken(job.token_enc, c.env.TOKEN_ENC_KEY);
    const joinUrl = new URL(`/s/${token}`, c.env.PUBLIC_BASE_URL).toString();
    return c.json({ joinUrl });
  })
  .get('/:id/summary', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const lines =
      job.status === 'closed'
        ? (await getFrozenLines(db, job.id)).map(frozenLineToSummary)
        : await computeLiveSummary(db, job);
    const lateEvents = await listLateUndecidedEvents(db, job.id);
    return c.json({
      frozen: job.status === 'closed',
      lines,
      unknowns: lines.filter((l) => l.lineType === 'unknown'),
      lateEvents,
    });
  })
  .get('/:id/changes', requireRole('member'), async (c) => {
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const cursor = Number(c.req.query('cursor') ?? '0');
    // Job changes plus changes to this job's own mappings, which also move its summary.
    const scoped = await listJobChangesAfter(c.get('db'), job.id, Number.isFinite(cursor) ? cursor : 0, 200);
    const last = scoped[scoped.length - 1];
    return c.json({ changes: scoped, nextCursor: last ? last.seq : cursor });
  })
  .get('/:id/events', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const limit = Math.min(Number(c.req.query('limit') ?? '200') || 200, 1000);
    const { events, nextCursor } = await listEventsPaged(db, job.id, {
      deviceId: c.req.query('device') || undefined,
      scannerName: c.req.query('scannerName') || undefined,
      barcode: c.req.query('barcode') || undefined,
      kind: (c.req.query('kind') as 'scan' | 'void' | 'correction' | undefined) || undefined,
      late: c.req.query('late') === undefined ? undefined : c.req.query('late') === 'true',
      cursor: c.req.query('cursor') || undefined,
      limit,
    });
    const conversionOf = await loadEventConversion(db, job);
    return c.json({ events: events.map((e) => ({ ...e, ...conversionOf(e) })), nextCursor });
  })
  .get('/:id/devices', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    const [devices, eventCounts] = await Promise.all([listDevices(db, job.id), countEventsByDevice(db, job.id)]);
    return c.json({
      devices: devices.map((d) => ({ ...d, event_count: eventCounts.get(d.device_id) ?? 0 })),
    });
  })
  .post('/:id/devices/:deviceId/revoke', requireRole('member'), async (c) => {
    const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
    await revokeDevice(c.get('db'), job.id, c.req.param('deviceId'), new Date().toISOString());
    return c.json({ ok: true });
  })
  .post('/:id/late-decisions', async (c) => {
    const db = c.get('db');
    const { job, access } = await requireJobAccess(c, c.req.param('id'), 'viewer');
    const session = c.get('session');
    if (!session) throw forbidden();
    const requiredRole = lateDecisionRequiredRole(job.status);
    if (!sessionHasRole(c, requiredRole)) throw missingRole(`Requires the ${requiredRole} role`);
    if (!accessAtLeast(access, 'editor')) throw forbidden('Requires editor access to this job');

    const body = lateDecisionsBody.parse(await readJson(c));
    // Deciding late events on a finished job changes its frozen result, i.e. it is a correction.
    if (job.status === 'closed') await reauthenticateAndRecheck(c, 'admin');
    const now = new Date().toISOString();
    await applyLateDecisions(c.env.DB, db, job.id, body.eventIds, body.decision, session.sub, now);

    if (job.status === 'closed') {
      const lines = await computeLiveSummary(db, job);
      await refreeze(c.env.DB, db, job.id, lines, session.sub, now);
    }
    return c.json({ ok: true });
  })
  .post('/:id/corrections', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'owner')).job;
    const check = checkStatusTransition('correctionOrVoid', job.status);
    if (!check.ok) throw invalidTransition('Corrections are only allowed on closed jobs');
    const session = c.get('session');
    if (!session) throw forbidden();

    const body = correctionBody.parse(await readJson(c));
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    if (body.kind === 'correction') {
      const normalized = normalizeBarcode(body.barcode);
      if (!normalized.ok) throw badRequest('invalid_barcode', 'Barcode failed normalization');
      let location: string | null = null;
      if (job.location_switching === 1) {
        const loc = body.location === undefined ? undefined : normalizeBarcode(body.location);
        if (!loc?.ok) throw badRequest('location_required', 'A location is required for this job');
        location = loc.norm;
      }
      await insertScanEvents(
        c.env.DB,
        db,
        job.id,
        [
          {
            id,
            kind: 'correction',
            barcodeRaw: body.barcode,
            barcodeNorm: normalized.norm,
            barcodeEan: normalized.ean,
            quantity: body.quantity,
            voidsEventId: null,
            location,
            deviceId: null,
            scannerName: null,
            actorSub: session.sub,
            actorName: session.name,
            reason: body.reason,
            clientScannedAt: now,
            serverReceivedAt: now,
            // Admin corrections are authoritative, not subject to the late-acceptance gate.
            late: false,
          },
        ],
        session.sub,
        now,
        'corrected',
      );
    } else {
      const target = await db.selectFrom('scan_events').selectAll().where('job_id', '=', job.id).where('id', '=', body.eventId).executeTakeFirst();
      if (!target) throw notFound('Event not found');
      await insertScanEvents(
        c.env.DB,
        db,
        job.id,
        [
          {
            id,
            kind: 'void',
            barcodeRaw: target.barcode_raw,
            barcodeNorm: target.barcode_norm,
            barcodeEan: target.barcode_ean,
            quantity: null,
            voidsEventId: body.eventId,
            location: target.location,
            deviceId: null,
            scannerName: null,
            actorSub: session.sub,
            actorName: session.name,
            reason: body.reason,
            clientScannedAt: now,
            serverReceivedAt: now,
            late: false,
          },
        ],
        session.sub,
        now,
        'corrected',
      );
    }

    const lines = await computeLiveSummary(db, job);
    await refreeze(c.env.DB, db, job.id, lines, session.sub, now);
    return c.json({ ok: true });
  })
  .post('/:id/refreeze', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'owner')).job;
    const check = checkStatusTransition('refreeze', job.status);
    if (!check.ok) throw invalidTransition('Re-freeze is only allowed on closed jobs');
    const session = c.get('session');
    if (!session) throw forbidden();
    const lines = await computeLiveSummary(db, job);
    await refreeze(c.env.DB, db, job.id, lines, session.sub, new Date().toISOString());
    return c.json({ ok: true });
  })
  .post('/:id/archive', requireRole('member'), (c) => setArchived(c, true))
  .post('/:id/unarchive', requireRole('member'), (c) => setArchived(c, false))
  .delete('/:id', requireRole('member'), async (c) => {
    const db = c.get('db');
    // Re-authenticates, then re-checks the member role and owner access against what the IdP now says.
    const job = (await requireJobAccessFresh(c, c.req.param('id'), 'owner')).job;
    const body = deleteJobBody.parse(await readJson(c));
    if (body.confirmName !== job.name) throw badRequest('name_mismatch', 'confirmName does not match the job name');
    const session = c.get('session');
    if (!session) throw forbidden();
    await deleteJobCascade(c.env.DB, db, job, session.sub, new Date().toISOString());
    return c.json({ ok: true });
  })
  .get('/:id/export/summary.csv', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const lines =
      job.status === 'closed'
        ? (await getFrozenLines(db, job.id)).map(frozenLineToSummary)
        : await computeLiveSummary(db, job);
    const rows = [
      ['line_type', 'sku', 'name', 'quantity', 'barcodes', 'location', 'converted_codes', 'multipliers'],
      ...lines.map((l) => [
        l.lineType,
        l.sku ?? '',
        l.displayName,
        String(l.quantity),
        l.barcodes.map((b) => b.barcode).join('|'),
        l.location ?? '',
        // Aligned with `barcodes`, one entry per raw barcode.
        l.barcodes.map((b) => b.convertedCode).join('|'),
        l.barcodes.map((b) => String(b.multiplier)).join('|'),
      ]),
    ];
    return csvResponse(c, `job-${job.id}-summary.csv`, withBom(toCsv(rows)));
  })
  .get('/:id/export/events.csv', requireRole('member'), async (c) => {
    const db = c.get('db');
    const job = (await requireJobAccess(c, c.req.param('id'), 'viewer')).job;
    const events = await listAllEvents(db, job.id);
    const conversionOf = await loadEventConversion(db, job);
    const header = [
      'id',
      'kind',
      'barcode_raw',
      'barcode_norm',
      'barcode_ean',
      'quantity',
      'voids_event_id',
      'device_id',
      'scanner_name',
      'actor_sub',
      'actor_name',
      'reason',
      'client_scanned_at',
      'server_received_at',
      'late',
      'late_decision',
      'location',
      'converted_code',
      'rule_id',
      'multiplier',
      'effective_quantity',
      'warnings',
    ];
    const rows = [
      header,
      ...events.map((e) => {
        const conv = conversionOf(e);
        return [
        e.id,
        e.kind,
        e.barcode_raw,
        e.barcode_norm,
        e.barcode_ean,
        e.quantity === null ? '' : String(e.quantity),
        e.voids_event_id ?? '',
        e.device_id ?? '',
        e.scanner_name ?? '',
        e.actor_sub ?? '',
        e.actor_name ?? '',
        e.reason ?? '',
        e.client_scanned_at,
        e.server_received_at,
        String(e.late),
        e.late_decision ?? '',
        e.location ?? '',
        conv.convertedCode,
        conv.ruleId ?? '',
        String(conv.multiplier),
        conv.effectiveQuantity === null ? '' : String(conv.effectiveQuantity),
        conv.warnings.join(';'),
        ];
      }),
    ];
    return csvResponse(c, `job-${job.id}-events.csv`, withBom(toCsv(rows)));
  });

function csvResponse(c: Context<AppBindings>, filename: string, csv: string) {
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', `attachment; filename="${filename}"`);
  return c.body(csv);
}

async function requireJobById(db: Db, id: string): Promise<JobsTable> {
  const job = await getJob(db, id);
  if (!job) throw notFound('Job not found');
  return job;
}

async function transitionStatus(c: Context<AppBindings>, action: 'pause' | 'resume', newStatus: 'open' | 'paused') {
  const db = c.get('db');
  const job = (await requireJobAccess(c, c.req.param('id'), 'editor')).job;
  const check = checkStatusTransition(action, job.status);
  if (!check.ok) throw invalidTransition();
  const session = c.get('session');
  if (!session) throw forbidden();
  await setJobStatus(c.env.DB, db, job.id, newStatus, session.sub, new Date().toISOString());
  return c.json({ job: await jobDtoOf(c, await requireJobById(db, job.id)) });
}

async function setArchived(c: Context<AppBindings>, archived: boolean) {
  const db = c.get('db');
  const job = (await requireJobAccess(c, c.req.param('id'), 'owner')).job;
  const session = c.get('session');
  if (!session) throw forbidden();
  await setJobArchived(c.env.DB, db, job.id, archived, session.sub, new Date().toISOString());
  return c.json({ ok: true });
}
