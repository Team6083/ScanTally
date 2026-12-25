import { ulid } from 'ulid';
import type { Db } from './client';
import { runBatch } from './batch';
import { changeLogInsert } from './changeLog';
import type { JobsTable } from './schema';
import { encryptToken, generateScannerToken, hashToken } from '../auth/scannerToken';
import { sharedWithPredicate } from './jobShares';
import { decodeCursor, encodeCursor } from '../shared/cursor';

export async function getJob(db: Db, id: string): Promise<JobsTable | undefined> {
  return db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirst();
}

export async function getJobByTokenHash(db: Db, tokenHash: string): Promise<JobsTable | undefined> {
  return db.selectFrom('jobs').selectAll().where('token_hash', '=', tokenHash).executeTakeFirst();
}

export interface JobListFilters {
  status?: 'open' | 'paused' | 'closed';
  archived?: boolean;
  search?: string;
  /** mine: I own it. shared: reachable through a share or general access, not mine. all: both (every job for admins). */
  scope?: 'all' | 'mine' | 'shared';
}

export interface JobViewer {
  sub: string;
  isAdmin: boolean;
}

export async function listJobs(db: Db, filters: JobListFilters, viewer: JobViewer): Promise<JobsTable[]> {
  let query = db.selectFrom('jobs').selectAll();
  const scope = filters.scope ?? 'all';
  if (scope === 'mine') {
    query = query.where('owner_sub', '=', viewer.sub);
  } else if (scope === 'shared') {
    query = query.where('owner_sub', '!=', viewer.sub).where(sharedWithPredicate(viewer.sub));
  } else if (!viewer.isAdmin) {
    query = query.where((eb) => eb.or([eb('owner_sub', '=', viewer.sub), sharedWithPredicate(viewer.sub)]));
  }
  if (filters.status) query = query.where('status', '=', filters.status);
  query = query.where('archived', '=', filters.archived ? 1 : 0);
  if (filters.search) query = query.where('name', 'like', `%${filters.search}%`);
  return query.orderBy('created_at', 'desc').execute();
}

export interface ExternalJobFilters {
  status?: 'open' | 'paused' | 'closed';
  updatedSince?: string;
  includeArchived?: boolean;
  cursor?: string;
  limit: number;
  /** Only jobs this person can see (admins see all). Unset: every job. */
  viewer?: JobViewer;
}

export async function listJobsForExternalApi(
  db: Db,
  filters: ExternalJobFilters,
): Promise<{ rows: JobsTable[]; nextCursor: string | null }> {
  let query = db.selectFrom('jobs').selectAll();
  const viewer = filters.viewer;
  if (viewer && !viewer.isAdmin) {
    query = query.where((eb) => eb.or([eb('owner_sub', '=', viewer.sub), sharedWithPredicate(viewer.sub)]));
  }
  if (filters.status) query = query.where('status', '=', filters.status);
  if (!filters.includeArchived) query = query.where('archived', '=', 0);
  if (filters.updatedSince) query = query.where('updated_at', '>=', filters.updatedSince);
  if (filters.cursor) {
    const [at, id] = decodeCursor(filters.cursor);
    query = query.where((eb) =>
      eb.or([eb('updated_at', '>', at ?? ''), eb.and([eb('updated_at', '=', at ?? ''), eb('id', '>', id ?? '')])]),
    );
  }

  const rows = await query.orderBy('updated_at', 'asc').orderBy('id', 'asc').limit(filters.limit + 1).execute();
  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  const last = page[page.length - 1];
  return { rows: page, nextCursor: hasMore && last ? encodeCursor([last.updated_at, last.id]) : null };
}

export interface NewJobParams {
  name: string;
  description: string | null;
  normalizeUpcEan: boolean;
  /** Feature switches, fixed after creation. Default to the Receiving count preset. */
  skuResolution?: boolean;
  locationSwitching?: boolean;
  duplicateWarning?: boolean;
  quantityInput?: boolean;
  createdBySub: string;
  createdByName: string;
  tokenEncKey: string;
  now: string;
}

export interface CreatedJob {
  job: JobsTable;
  token: string;
}

export async function createJob(d1: D1Database, db: Db, params: NewJobParams): Promise<CreatedJob> {
  const id = ulid();
  const token = generateScannerToken();
  const [tokenHash, tokenEnc] = await Promise.all([hashToken(token), encryptToken(token, params.tokenEncKey)]);

  const row: JobsTable = {
    id,
    name: params.name,
    description: params.description,
    status: 'open',
    normalize_upc_ean: params.normalizeUpcEan ? 1 : 0,
    sku_resolution: (params.skuResolution ?? true) ? 1 : 0,
    location_switching: (params.locationSwitching ?? false) ? 1 : 0,
    duplicate_warning: (params.duplicateWarning ?? false) ? 1 : 0,
    quantity_input: (params.quantityInput ?? true) ? 1 : 0,
    token_hash: tokenHash,
    token_enc: tokenEnc,
    token_version: 1,
    archived: 0,
    created_by_sub: params.createdBySub,
    created_by_name: params.createdByName,
    owner_sub: params.createdBySub,
    general_access: 'off',
    created_at: params.now,
    updated_at: params.now,
    closed_at: null,
    closed_by_sub: null,
  };

  await runBatch(d1, [
    db.insertInto('jobs').values(row).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: id, change: 'created', actor: params.createdBySub, at: params.now }),
  ]);

  return { job: row, token };
}

export interface UpdateJobMetaParams {
  name?: string;
  description?: string | null;
  normalizeUpcEan?: boolean;
}

export async function updateJobMeta(
  d1: D1Database,
  db: Db,
  id: string,
  params: UpdateJobMetaParams,
  actor: string,
  now: string,
): Promise<void> {
  const update: Record<string, unknown> = { updated_at: now };
  if (params.name !== undefined) update.name = params.name;
  if (params.description !== undefined) update.description = params.description;
  if (params.normalizeUpcEan !== undefined) update.normalize_upc_ean = params.normalizeUpcEan ? 1 : 0;

  await runBatch(d1, [
    db.updateTable('jobs').set(update).where('id', '=', id).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: id, change: 'updated', actor, at: now }),
  ]);
}

export async function setJobStatus(
  d1: D1Database,
  db: Db,
  id: string,
  status: 'open' | 'paused' | 'closed',
  actor: string,
  now: string,
  closedBySub?: string,
): Promise<void> {
  const update: Record<string, unknown> = { status, updated_at: now };
  if (status === 'closed') {
    update.closed_at = now;
    update.closed_by_sub = closedBySub ?? null;
  }
  await runBatch(d1, [
    db.updateTable('jobs').set(update).where('id', '=', id).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: id, change: 'status_changed', actor, at: now }),
  ]);
}

export interface RegeneratedToken {
  token: string;
  tokenVersion: number;
}

export async function regenerateToken(
  d1: D1Database,
  db: Db,
  job: JobsTable,
  tokenEncKey: string,
  actor: string,
  now: string,
): Promise<RegeneratedToken> {
  const token = generateScannerToken();
  const [tokenHash, tokenEnc] = await Promise.all([hashToken(token), encryptToken(token, tokenEncKey)]);
  const tokenVersion = job.token_version + 1;

  await runBatch(d1, [
    db
      .updateTable('jobs')
      .set({ token_hash: tokenHash, token_enc: tokenEnc, token_version: tokenVersion, updated_at: now })
      .where('id', '=', job.id)
      .compile(),
    // Regenerating invalidates every device's membership outright (not just a revoke flag), so a
    // rejoin under the new token always starts from a clean job_devices row.
    db.deleteFrom('job_devices').where('job_id', '=', job.id).compile(),
    changeLogInsert(db, { entityType: 'job', entityId: job.id, change: 'updated', actor, at: now }),
  ]);

  return { token, tokenVersion };
}

export async function setJobArchived(
  d1: D1Database,
  db: Db,
  id: string,
  archived: boolean,
  actor: string,
  now: string,
): Promise<void> {
  await runBatch(d1, [
    db.updateTable('jobs').set({ archived: archived ? 1 : 0, updated_at: now }).where('id', '=', id).compile(),
    changeLogInsert(db, {
      entityType: 'job',
      entityId: id,
      change: archived ? 'archived' : 'unarchived',
      actor,
      at: now,
    }),
  ]);
}

export async function deleteJobCascade(d1: D1Database, db: Db, job: JobsTable, actor: string, now: string): Promise<void> {
  await runBatch(d1, [
    db.deleteFrom('scan_events').where('job_id', '=', job.id).compile(),
    db.deleteFrom('job_devices').where('job_id', '=', job.id).compile(),
    db.deleteFrom('job_result_lines').where('job_id', '=', job.id).compile(),
    db.deleteFrom('job_barcode_mappings').where('job_id', '=', job.id).compile(),
    db.deleteFrom('job_shares').where('job_id', '=', job.id).compile(),
    db.deleteFrom('jobs').where('id', '=', job.id).compile(),
    db
      .insertInto('job_tombstones')
      .values({ job_id: job.id, name: job.name, deleted_at: now, deleted_by_sub: actor })
      .compile(),
    changeLogInsert(db, { entityType: 'job', entityId: job.id, change: 'deleted', actor, at: now }),
  ]);
}
