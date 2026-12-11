import { sql } from 'kysely';
import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import type { ChangeKind, LateDecision, ScanEventKind, ScanEventsTable } from './schema';

export interface ScanEventInsert {
  id: string;
  kind: ScanEventKind;
  barcodeRaw: string;
  barcodeNorm: string;
  barcodeEan: string;
  quantity: number | null;
  voidsEventId: string | null;
  location?: string | null;
  deviceId: string | null;
  scannerName: string | null;
  actorSub: string | null;
  actorName: string | null;
  reason: string | null;
  clientScannedAt: string;
  serverReceivedAt: string;
  late: boolean;
  groupId?: string | null;
}

export interface InsertedScanEvent {
  id: string;
  inserted: boolean;
}

/**
 * Idempotent, atomic batch insert: duplicate IDs are ignored (D1Result.meta.changes === 0 for
 * that statement), and the job's updated_at + a change_log row land in the same D1 batch.
 */
export async function insertScanEvents(
  d1: D1Database,
  db: Db,
  jobId: string,
  events: ScanEventInsert[],
  actor: string,
  now: string,
  changeKind: Extract<ChangeKind, 'events_appended' | 'corrected'> = 'events_appended',
): Promise<InsertedScanEvent[]> {
  if (events.length === 0) return [];

  const insertQueries = events.map((e) =>
    db
      .insertInto('scan_events')
      .values({
        id: e.id,
        job_id: jobId,
        kind: e.kind,
        barcode_raw: e.barcodeRaw,
        barcode_norm: e.barcodeNorm,
        barcode_ean: e.barcodeEan,
        quantity: e.quantity,
        voids_event_id: e.voidsEventId,
        location: e.location ?? null,
        device_id: e.deviceId,
        scanner_name: e.scannerName,
        actor_sub: e.actorSub,
        actor_name: e.actorName,
        reason: e.reason,
        client_scanned_at: e.clientScannedAt,
        server_received_at: e.serverReceivedAt,
        late: e.late ? 1 : 0,
        late_decision: null,
        group_id: e.groupId ?? null,
      })
      .onConflict((oc) => oc.column('id').doNothing())
      .compile(),
  );

  const results = await runBatch(d1, [
    ...insertQueries,
    db.updateTable('jobs').set({ updated_at: now }).where('id', '=', jobId).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: jobId, change: changeKind, actor, at: now }),
  ]);

  return events.map((e, i) => ({ id: e.id, inserted: (results[i]?.meta.changes ?? 0) > 0 }));
}

export async function getEvent(db: Db, jobId: string, id: string): Promise<ScanEventsTable | undefined> {
  return db.selectFrom('scan_events').selectAll().where('job_id', '=', jobId).where('id', '=', id).executeTakeFirst();
}

export async function listAllEvents(db: Db, jobId: string): Promise<ScanEventsTable[]> {
  // Arrival order (insertion order breaks ties inside one request), which the duplicate rule relies on.
  return db.selectFrom('scan_events').selectAll().where('job_id', '=', jobId).orderBy('server_received_at').orderBy(sql`rowid`).execute();
}

/** Per-device event counts for the console's Devices screen. */
export async function countEventsByDevice(db: Db, jobId: string): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom('scan_events')
    .select(({ fn }) => ['device_id', fn.countAll().as('count')])
    .where('job_id', '=', jobId)
    .where('device_id', 'is not', null)
    .groupBy('device_id')
    .execute();
  return new Map(rows.filter((r): r is typeof r & { device_id: string } => r.device_id !== null).map((r) => [r.device_id, Number(r.count)]));
}

export async function lastEventsForDevice(db: Db, jobId: string, deviceId: string, limit: number): Promise<ScanEventsTable[]> {
  return db
    .selectFrom('scan_events')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('device_id', '=', deviceId)
    .orderBy('server_received_at', 'desc')
    .limit(limit)
    .execute();
}

/** The device's most recent non-voided scan in this job (for "Undo last"). */
export async function lastNonVoidedScanForDevice(
  db: Db,
  jobId: string,
  deviceId: string,
): Promise<ScanEventsTable | undefined> {
  const events = await db
    .selectFrom('scan_events')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('device_id', '=', deviceId)
    .where('kind', '=', 'scan')
    .orderBy('server_received_at', 'desc')
    .execute();

  const voided = new Set(
    (await db.selectFrom('scan_events').select('voids_event_id').where('job_id', '=', jobId).where('kind', '=', 'void').execute())
      .map((r) => r.voids_event_id)
      .filter((v): v is string => v !== null),
  );

  return events.find((e) => !voided.has(e.id));
}

export interface EventFilters {
  deviceId?: string;
  scannerName?: string;
  barcode?: string;
  kind?: ScanEventKind;
  late?: boolean;
  cursor?: string;
  limit: number;
}

export async function listEventsPaged(
  db: Db,
  jobId: string,
  filters: EventFilters,
): Promise<{ events: ScanEventsTable[]; nextCursor: string | null }> {
  let query = db.selectFrom('scan_events').selectAll().where('job_id', '=', jobId);
  if (filters.deviceId) query = query.where('device_id', '=', filters.deviceId);
  if (filters.scannerName) query = query.where('scanner_name', '=', filters.scannerName);
  if (filters.barcode) query = query.where('barcode_norm', '=', filters.barcode);
  if (filters.kind) query = query.where('kind', '=', filters.kind);
  if (filters.late !== undefined) query = query.where('late', '=', filters.late ? 1 : 0);
  if (filters.cursor) query = query.where('server_received_at', '>', filters.cursor);

  const events = await query.orderBy('server_received_at', 'asc').limit(filters.limit + 1).execute();
  const hasMore = events.length > filters.limit;
  const page = hasMore ? events.slice(0, filters.limit) : events;
  const last = page[page.length - 1];
  return { events: page, nextCursor: hasMore && last ? last.server_received_at : null };
}

export async function listLateUndecidedEvents(db: Db, jobId: string): Promise<ScanEventsTable[]> {
  return db
    .selectFrom('scan_events')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('late', '=', 1)
    .where('late_decision', 'is', null)
    .orderBy('server_received_at', 'asc')
    .execute();
}

export async function applyLateDecisions(
  d1: D1Database,
  db: Db,
  jobId: string,
  eventIds: string[],
  decision: LateDecision,
  actor: string,
  now: string,
): Promise<void> {
  if (eventIds.length === 0) return;
  await runBatch(d1, [
    db
      .updateTable('scan_events')
      .set({ late_decision: decision })
      .where('job_id', '=', jobId)
      .where('id', 'in', eventIds)
      .compile(),
    db.updateTable('jobs').set({ updated_at: now }).where('id', '=', jobId).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: jobId, change: 'events_appended', actor, at: now }),
  ]);
}
