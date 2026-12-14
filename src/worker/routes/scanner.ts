import { Hono, type Context } from 'hono';
import type { AppBindings } from '../app-context';
import { AppError, badRequest, deviceRevoked, forbidden, notFound, parseJsonText, readJson } from '../errors';
import { enforceBadTokenRateLimit } from '../rate-limit';
import { hashToken } from '../../auth/scannerToken';
import { getJobByTokenHash } from '../../db/jobs';
import { getDevice, touchDeviceLastSeen, upsertDeviceOnJoin } from '../../db/jobDevices';
import { insertScanEvents, lastEventsForDevice, lastNonVoidedScanForDevice, listAllEvents } from '../../db/scanEvents';
import { computeLiveSummary, loadJobConverter, type ResolvedSummaryLine } from '../../db/summary';
import { getLocationPrefix } from '../../db/settings';
import { findAlreadyScanned } from '../../domain/duplicates';
import { createJobMapping, DuplicateJobMappingError, jobMappingsMatchingKeys } from '../../db/jobBarcodeMappings';
import { mappingsMatchingKeys } from '../../db/barcodeMappings';
import { existingSkuSet } from '../../db/skuRefs';
import { assertSkuResolutionOn, checkMappingBarcode, SCANNER_ACTOR_PREFIX } from '../mappingBarcode';
import { normalizeBarcode, toEan13 } from '../../domain/normalization';
import { isLateArrival } from '../../domain/lifecycle';
import { resolutionKey, resolutionMode, resolveBarcode } from '../../domain/resolution';
import { eventsBody, scannerMappingBody, sessionBody, MAX_BODY_BYTES, MAX_QUANTITY, MIN_QUANTITY, type ScanEventInput } from '../../shared/schemas/scanner';
import type { JobsTable } from '../../db/schema';
import type { Db } from '../../db/client';

async function resolveJobOrFail(c: Context<AppBindings>, token: string): Promise<JobsTable> {
  const tokenHash = await hashToken(token);
  const job = await getJobByTokenHash(c.get('db'), tokenHash);
  if (!job) {
    await enforceBadTokenRateLimit(c.env, c.req.raw);
    throw notFound('Invalid token');
  }
  return job;
}

export const scannerRoutes = new Hono<AppBindings>()
  .post('/session', async (c) => {
    const body = sessionBody.parse(await readJson(c));
    const job = await resolveJobOrFail(c, body.token);
    c.set('logJobId', job.id);

    const db = c.get('db');
    const existingDevice = await getDevice(db, job.id, body.deviceId);
    if (existingDevice?.revoked_at) throw deviceRevoked();

    const now = new Date().toISOString();
    await upsertDeviceOnJoin(db, {
      jobId: job.id,
      deviceId: body.deviceId,
      scannerName: body.scannerName,
      userAgent: body.userAgent ?? null,
      now,
    });

    return c.json({
      jobId: job.id,
      jobName: job.name,
      status: job.status,
      ...(await jobSwitches(db, job)),
      serverTime: now,
    });
  })
  .post('/events', async (c) => {
    const rawText = await c.req.text();
    if (new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
      throw new AppError(413, 'payload_too_large', 'Request body exceeds 64 KB');
    }
    const body = eventsBody.parse(parseJsonText(rawText));
    const job = await resolveJobOrFail(c, body.token);
    c.set('logJobId', job.id);

    const db = c.get('db');
    const device = await getDevice(db, job.id, body.deviceId);
    if (device?.revoked_at) throw deviceRevoked();

    const now = new Date().toISOString();
    const late = isLateArrival(job.status);

    let toInsert: { input: ScanEventInput; row: Parameters<typeof insertScanEvents>[3][number] }[] = [];
    const rejected: { id: string; reason: string }[] = [];

    const eventIds = new Set<string>();
    for (const input of body.events) {
      if (eventIds.has(input.id)) throw badRequest('duplicate_event_id', 'Event ids must be unique within a request');
      eventIds.add(input.id);
    }

    // A group (Edit qty) is exactly one void + one replacement scan, and must arrive whole in one request.
    const groups = new Map<string, ScanEventInput[]>();
    for (const input of body.events) {
      if (input.groupId) groups.set(input.groupId, [...(groups.get(input.groupId) ?? []), input]);
    }
    for (const members of groups.values()) {
      if (members.length < 2) throw badRequest('incomplete_group', 'Events sharing a groupId must be sent in the same request');
      if (members.length !== 2 || members.filter((m) => m.kind === 'void').length !== 1) {
        throw badRequest('invalid_group', 'A group must be exactly one void and one scan');
      }
    }

    // A group comes back as a whole: all members already stored (a re-send) -> all duplicate; only
    // some stored (a reused id) -> the group is rejected rather than half-inserted.
    const duplicateGroups = new Set<string>();
    const conflictGroups = new Set<string>();
    if (groups.size > 0) {
      const memberIds = [...groups.values()].flatMap((members) => members.map((m) => m.id));
      const existing = new Set(
        (await db.selectFrom('scan_events').select('id').where('id', 'in', memberIds).execute()).map((r) => r.id),
      );
      for (const [gid, members] of groups) {
        const stored = members.filter((m) => existing.has(m.id)).length;
        if (stored === members.length) duplicateGroups.add(gid);
        else if (stored > 0) conflictGroups.add(gid);
      }
    }

    // Scans earlier in this request count as void targets, so a queued scan can be edited before it was ever delivered.
    const scansInRequest = new Set<string>();
    // Voids that resolved their target from this request rather than the DB (re-checked if that scan gets dropped).
    const voidsOnRequestScan = new Map<string, string>();

    for (const input of body.events) {
      if (input.groupId && conflictGroups.has(input.groupId)) {
        rejected.push({ id: input.id, reason: 'group_id_conflict' });
        continue;
      }
      // Without quantity input every scan counts 1 and there is nothing to edit, so Edit qty groups are refused outright.
      if (input.groupId && job.quantity_input !== 1) {
        rejected.push({ id: input.id, reason: 'quantity_input_off' });
        continue;
      }
      if (input.kind === 'scan') {
        if (!input.barcode) {
          rejected.push({ id: input.id, reason: 'missing_barcode' });
          continue;
        }
        const normalized = normalizeBarcode(input.barcode);
        if (!normalized.ok) {
          rejected.push({ id: input.id, reason: normalized.reason });
          continue;
        }
        const quantity = input.quantity ?? 1;
        if (quantity < MIN_QUANTITY || quantity > MAX_QUANTITY || (job.quantity_input !== 1 && quantity !== 1)) {
          rejected.push({ id: input.id, reason: 'invalid_quantity' });
          continue;
        }
        // The location is only meaningful (and only kept) for jobs that switch locations.
        let location: string | null = null;
        if (job.location_switching === 1) {
          const loc = input.location === undefined ? undefined : normalizeBarcode(input.location);
          if (!loc?.ok) {
            rejected.push({ id: input.id, reason: 'location_required' });
            continue;
          }
          location = loc.norm;
        }
        toInsert.push({
          input,
          row: {
            id: input.id,
            kind: 'scan',
            barcodeRaw: input.barcode,
            barcodeNorm: normalized.norm,
            barcodeEan: normalized.ean,
            quantity,
            voidsEventId: null,
            location,
            deviceId: body.deviceId,
            scannerName: device?.scanner_name ?? null,
            actorSub: null,
            actorName: null,
            reason: null,
            clientScannedAt: input.clientScannedAt,
            serverReceivedAt: now,
            late,
            groupId: input.groupId ?? null,
          },
        });
        scansInRequest.add(input.id);
      } else {
        if (!input.voidsEventId) {
          rejected.push({ id: input.id, reason: 'missing_voids_event_id' });
          continue;
        }
        const target = await getEventOwnedByDevice(db, job.id, input.voidsEventId, body.deviceId);
        const targetInRequest = scansInRequest.has(input.voidsEventId)
          ? toInsert.find((t) => t.input.id === input.voidsEventId)?.row
          : undefined;
        const targetRow = target
          ? { barcodeRaw: target.barcode_raw, barcodeNorm: target.barcode_norm, barcodeEan: target.barcode_ean, location: target.location }
          : targetInRequest;
        if (!targetRow) {
          rejected.push({ id: input.id, reason: 'void_target_not_found' });
          continue;
        }
        if (!target) voidsOnRequestScan.set(input.id, input.voidsEventId);
        toInsert.push({
          input,
          row: {
            id: input.id,
            kind: 'void',
            barcodeRaw: targetRow.barcodeRaw,
            barcodeNorm: targetRow.barcodeNorm,
            barcodeEan: targetRow.barcodeEan,
            quantity: null,
            voidsEventId: input.voidsEventId,
            location: targetRow.location,
            deviceId: body.deviceId,
            scannerName: device?.scanner_name ?? null,
            actorSub: null,
            actorName: null,
            reason: null,
            clientScannedAt: input.clientScannedAt,
            serverReceivedAt: now,
            late,
            groupId: input.groupId ?? null,
          },
        });
      }
    }

    // All-or-nothing per group: if any member was rejected, the whole group is. Dropping a scan can in
    // turn orphan a void that targeted it within this request, so repeat until nothing changes.
    for (let changed = true; changed; ) {
      changed = false;
      const rejectedIds = new Set(rejected.map((r) => r.id));
      const rejectedGroups = new Set(body.events.filter((e) => e.groupId && rejectedIds.has(e.id)).map((e) => e.groupId as string));
      const keptIds = new Set(toInsert.map((t) => t.input.id));
      const kept: typeof toInsert = [];
      for (const entry of toInsert) {
        const gid = entry.input.groupId;
        const target = voidsOnRequestScan.get(entry.input.id);
        if (gid && rejectedGroups.has(gid)) {
          rejected.push({ id: entry.input.id, reason: 'group_rejected' });
        } else if (target !== undefined && !keptIds.has(target)) {
          rejected.push({ id: entry.input.id, reason: 'void_target_not_found' });
        } else {
          kept.push(entry);
          continue;
        }
        changed = true;
      }
      toInsert = kept;
    }

    // Groups that were already stored are not written again; they report as duplicates below.
    const inserted = await insertScanEvents(
      c.env.DB,
      db,
      job.id,
      toInsert.filter((t) => !(t.input.groupId && duplicateGroups.has(t.input.groupId))).map((t) => t.row),
      'scanner',
      now,
    );
    await touchDeviceLastSeen(db, job.id, body.deviceId, now);

    const insertedById = new Map(inserted.map((r) => [r.id, r.inserted]));
    // Normalize per group so a mixed outcome (e.g. a concurrent re-send) never splits a group.
    for (const members of groups.values()) {
      if (!members.every((m) => insertedById.get(m.id))) for (const m of members) insertedById.set(m.id, false);
    }
    const mode = resolutionMode(job.normalize_upc_ean === 1);
    // One read of the job's events serves both the summary and the duplicate check.
    const allEvents = toInsert.length > 0 ? await listAllEvents(db, job.id) : [];
    // One snapshot of the conversion rules serves the summary and the duplicate check.
    const convert = await loadJobConverter(db, job);
    const summary = toInsert.length > 0 ? await computeLiveSummary(db, job, { events: allEvents, convert }) : [];
    const alreadyScanned =
      job.duplicate_warning === 1
        ? findAlreadyScanned(
            allEvents.map((e) => ({
              id: e.id,
              kind: e.kind,
              // The same barcode written two ways is still one item once converted.
              key: convert(resolutionKey(mode, e.barcode_norm, e.barcode_ean)).convertedCode,
              late: e.late === 1,
              lateDecision: e.late_decision,
              voidsEventId: e.voids_event_id,
            })),
          )
        : new Set<string>();

    const results = body.events.map((input) => {
      const rejection = rejected.find((r) => r.id === input.id);
      if (rejection) return { id: input.id, result: 'rejected' as const, reason: rejection.reason };

      const entry = toInsert.find((t) => t.input.id === input.id);
      if (!entry) return { id: input.id, result: 'rejected' as const, reason: 'unknown' };

      const wasInserted = insertedById.get(input.id) ?? false;
      if (input.kind === 'void') {
        return { id: input.id, result: wasInserted ? ('inserted' as const) : ('duplicate' as const), late };
      }

      const key = resolutionKey(mode, entry.row.barcodeNorm, entry.row.barcodeEan);
      const resolvedLine = findLine(summary, job, key, entry.row.location ?? null);

      return {
        id: input.id,
        result: wasInserted ? ('inserted' as const) : ('duplicate' as const),
        late,
        resolution: resolvedLine ? resolutionOf(resolvedLine, key) : null,
        effectiveQuantity: resolvedLine ? effectiveQuantityOf(resolvedLine, key, entry.row.quantity) : null,
        skuTotal: resolvedLine ? resolvedLine.quantity : null,
        alreadyScanned: alreadyScanned.has(input.id),
      };
    });

    return c.json({ results });
  })
  .get('/state', async (c) => {
    const token = c.req.query('token');
    const deviceId = c.req.query('deviceId');
    if (!token || !deviceId) throw badRequest('invalid_request', 'token and deviceId are required');

    const job = await resolveJobOrFail(c, token);
    c.set('logJobId', job.id);
    const db = c.get('db');

    const device = await getDevice(db, job.id, deviceId);
    if (device?.revoked_at) throw deviceRevoked();

    const recent = await lastEventsForDevice(db, job.id, deviceId, 10);
    const allVoids = (await listAllEvents(db, job.id)).filter((e) => e.kind === 'void');
    const voidedIds = new Set(allVoids.map((e) => e.voids_event_id).filter((v): v is string => v !== null));

    const mode = resolutionMode(job.normalize_upc_ean === 1);
    const summary = await computeLiveSummary(db, job);

    const recentEvents = recent.map((e) => {
      const key = resolutionKey(mode, e.barcode_norm, e.barcode_ean);
      const line = findLine(summary, job, key, e.location);
      return {
        id: e.id,
        kind: e.kind,
        barcode: e.barcode_raw,
        quantity: e.quantity,
        location: e.location,
        voided: voidedIds.has(e.id),
        late: e.late === 1,
        lateDecision: e.late_decision,
        clientScannedAt: e.client_scanned_at,
        resolution: line ? resolutionOf(line, key) : null,
        effectiveQuantity: line ? effectiveQuantityOf(line, key, e.quantity) : null,
        skuTotal: line ? line.quantity : null,
      };
    });

    return c.json({
      jobId: job.id,
      jobName: job.name,
      status: job.status,
      ...(await jobSwitches(db, job)),
      serverTime: new Date().toISOString(),
      recentEvents,
    });
  })
  /**
   * The scanner names the SKU of a barcode the job doesn't know. Written as a job mapping (never a
   * global one), only while the job is open, and only for a barcode this device has scanned in this
   * job. The mapping and its change log record `scanner:<deviceId>` as the author, so the console can
   * show which scanner set it. Never queued offline: the scanner sends it only while connected.
   */
  .post('/mappings', async (c) => {
    const body = scannerMappingBody.parse(await readJson(c));
    const job = await resolveJobOrFail(c, body.token);
    c.set('logJobId', job.id);
    const db = c.get('db');

    assertSkuResolutionOn(job);
    const device = await getDevice(db, job.id, body.deviceId);
    if (!device) throw forbidden('Device has not joined this job');
    if (device.revoked_at) throw deviceRevoked();
    if (job.status !== 'open') throw new AppError(409, 'job_not_open', 'Mappings can only be added from the scanner while the job is open');

    const barcodeNorm = await checkMappingBarcode(db, body.barcode);
    // Every check below compares on the column this job resolves by (barcode_ean when the job
    // treats UPC-A and EAN-13 as one), so two spellings of one barcode can't get two mappings.
    const mode = resolutionMode(job.normalize_upc_ean === 1);
    const key = resolutionKey(mode, barcodeNorm, toEan13(barcodeNorm));
    const keyColumn = mode === 'ean' ? 'barcode_ean' : 'barcode_norm';

    // Only a scan of this device that was not undone counts.
    const scannedHere = await db
      .selectFrom('scan_events as s')
      .select('s.id')
      .where('s.job_id', '=', job.id)
      .where('s.device_id', '=', body.deviceId)
      .where('s.kind', '=', 'scan')
      .where(`s.${keyColumn}`, '=', key)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('scan_events as v').select('v.id').where('v.job_id', '=', job.id).where('v.kind', '=', 'void').whereRef('v.voids_event_id', '=', 's.id'),
          ),
        ),
      )
      .executeTakeFirst();
    if (!scannedHere) throw new AppError(403, 'not_scanned_by_device', 'A scanner can only map barcodes it has scanned in this job');

    // Mappings are keyed by the converted code, so a barcode a rule rewrites is mapped under what it
    // becomes (the device is not asked). `key` stays the raw scan for the "scanned here" check above.
    const conversion = (await loadJobConverter(db, job))(key);
    if (conversion.empty) throw badRequest('conversion_empty', 'A conversion rule rewrites this barcode to nothing');
    const mappingNorm = conversion.ruleId === null ? barcodeNorm : await checkMappingBarcode(db, conversion.convertedCode);
    const mappingKey = conversion.ruleId === null ? key : resolutionKey(mode, mappingNorm, toEan13(mappingNorm));

    // The scanner may only name the SKU of a barcode the job doesn't know yet: never override a job
    // mapping, a global mapping or a SKU-reference match (members do that from the console).
    const [jobMatches, globalMatches, skuSet] = await Promise.all([
      jobMappingsMatchingKeys(db, job.id, mode, [mappingKey]),
      mappingsMatchingKeys(db, mode, [mappingKey]),
      existingSkuSet(db, [mappingKey]),
    ]);
    if (jobMatches.length > 0) {
      throw new AppError(409, 'duplicate_mapping', 'This job already has a mapping for this barcode', { sku: jobMatches[0]!.sku });
    }
    const current = resolveBarcode({ key: mappingKey, skuRefExists: skuSet.has(mappingKey), jobMappingMatches: [], globalMappingMatches: globalMatches });
    if (current.kind === 'resolved') {
      throw new AppError(409, 'already_known', 'This barcode already resolves to a SKU', { sku: current.sku });
    }

    const now = new Date().toISOString();
    let id: string;
    try {
      id = await createJobMapping(c.env.DB, db, {
        jobId: job.id,
        barcodeNorm: mappingNorm,
        sku: body.sku,
        note: null,
        createdBySub: `${SCANNER_ACTOR_PREFIX}${body.deviceId}`,
        reason: null,
        now,
        alsoGlobal: false,
        globalExists: false,
        mode,
      });
    } catch (err) {
      // Another device mapped this barcode (or its other spelling) between the check above and
      // the insert. The insert is conditional on the key still being free, so nothing was written.
      if (!(err instanceof DuplicateJobMappingError)) throw err;
      throw new AppError(409, 'duplicate_mapping', 'This job already has a mapping for this barcode', { sku: err.sku });
    }

    // Report how the barcode resolves now, so the scanner can show the SKU and its running total.
    const summary = await computeLiveSummary(db, job);
    // Same normalization as /events, so a location with stray whitespace still matches the stored line.
    const loc = body.location === undefined ? undefined : normalizeBarcode(body.location);
    const line = findLine(summary, job, key, loc?.ok ? loc.norm : null);
    return c.json(
      {
        id,
        sku: body.sku,
        resolution: line ? resolutionOf(line, key) : null,
        skuTotal: line ? line.quantity : null,
      },
      201,
    );
  })
  .post('/undo-last', async (c) => {
    const body = sessionBody.pick({ token: true, deviceId: true }).parse(await readJson(c));
    const job = await resolveJobOrFail(c, body.token);
    c.set('logJobId', job.id);
    const db = c.get('db');

    const device = await getDevice(db, job.id, body.deviceId);
    if (device?.revoked_at) throw deviceRevoked();

    const target = await lastNonVoidedScanForDevice(db, job.id, body.deviceId);
    if (!target) throw notFound('No scan to undo');

    const now = new Date().toISOString();
    const voidId = crypto.randomUUID();
    await insertScanEvents(
      c.env.DB,
      db,
      job.id,
      [
        {
          id: voidId,
          kind: 'void',
          barcodeRaw: target.barcode_raw,
          barcodeNorm: target.barcode_norm,
          barcodeEan: target.barcode_ean,
          quantity: null,
          voidsEventId: target.id,
          location: target.location,
          deviceId: body.deviceId,
          scannerName: device?.scanner_name ?? null,
          actorSub: null,
          actorName: null,
          reason: null,
          clientScannedAt: now,
          serverReceivedAt: now,
          late: isLateArrival(job.status),
        },
      ],
      'scanner',
      now,
    );

    return c.json({ voidedEventId: target.id, voidId });
  });

/** Switches the scanner needs to shape its UI; the prefix rides along so a settings change reaches devices on the next poll. */
async function jobSwitches(db: Db, job: JobsTable) {
  return {
    normalizeUpcEan: job.normalize_upc_ean === 1,
    skuResolution: job.sku_resolution === 1,
    locationSwitching: job.location_switching === 1,
    duplicateWarning: job.duplicate_warning === 1,
    quantityInput: job.quantity_input === 1,
    locationPrefix: await getLocationPrefix(db),
  };
}

/**
 * The summary line a scan landed in. With locations the same barcode shows up in several lines, so
 * the location has to match too (a job without locations has null on every line).
 */
function findLine(summary: ResolvedSummaryLine[], job: Pick<JobsTable, 'location_switching'>, key: string, location: string | null) {
  return summary.find(
    (l) => l.barcodes.some((b) => b.barcode === key) && (job.location_switching !== 1 || l.location === (location ?? '')),
  );
}

/** Barcode lines carry no SKU or name; the scanner presents them from the job's switch. */
function resolutionOf(line: ResolvedSummaryLine, key: string) {
  // Lines group raw keys by what they converted to, and `key` is the raw one, so this always finds it.
  const b = line.barcodes.find((x) => x.barcode === key);
  const conversion = {
    convertedCode: b?.convertedCode ?? key,
    ruleId: b?.ruleId ?? null,
    multiplier: b?.multiplier ?? 1,
    warnings: b?.warnings ?? [],
  };
  if (line.lineType === 'barcode') return { sku: null, name: null, unknownReason: null, source: null, ...conversion };
  return { sku: line.sku, name: line.displayName, unknownReason: line.unknownReason, source: b?.source ?? null, ...conversion };
}

/** What this scan added to its line: the entered quantity times the conversion multiplier. */
function effectiveQuantityOf(line: ResolvedSummaryLine, key: string, quantity: number | null): number | null {
  if (quantity === null) return null;
  return quantity * (line.barcodes.find((b) => b.barcode === key)?.multiplier ?? 1);
}

async function getEventOwnedByDevice(db: Db, jobId: string, eventId: string, deviceId: string) {
  const event = await db
    .selectFrom('scan_events')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('id', '=', eventId)
    .where('device_id', '=', deviceId)
    .executeTakeFirst();
  return event;
}
