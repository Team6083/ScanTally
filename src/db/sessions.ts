import type { Db } from './client';
import type { SessionsTable } from './schema';

export const SESSION_CLEANUP_NULL_EXPIRY_DAYS = 30;

export async function getSession(db: Db, id: string): Promise<SessionsTable | undefined> {
  return db.selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirst();
}

export async function insertSession(db: Db, row: SessionsTable): Promise<void> {
  await db.insertInto('sessions').values(row).execute();
}

export async function deleteSession(db: Db, id: string): Promise<void> {
  await db.deleteFrom('sessions').where('id', '=', id).execute();
}

/** Throttled bookkeeping for the cleanup of sessions whose refresh token has no known expiry. */
export async function touchSession(db: Db, id: string, now: string): Promise<void> {
  await db.updateTable('sessions').set({ last_seen_at: now }).where('id', '=', id).execute();
}

/**
 * Optimistic lock for refreshing: succeeds for exactly one caller. It only matches while the row
 * still has the access token expiry the caller read (nobody refreshed in the meantime) and no
 * unexpired lease is held. D1 reports whether a row changed, which is how the loser finds out.
 */
export async function claimRefresh(
  db: Db,
  id: string,
  observedAccessExpiresAt: string,
  lockUntil: string,
  now: string,
): Promise<boolean> {
  const result = await db
    .updateTable('sessions')
    .set({ refresh_lock_until: lockUntil })
    .where('id', '=', id)
    .where('access_expires_at', '=', observedAccessExpiresAt)
    .where((eb) => eb.or([eb('refresh_lock_until', 'is', null), eb('refresh_lock_until', '<', now)]))
    .executeTakeFirst();
  return Number(result.numUpdatedRows ?? 0) > 0;
}

export interface RefreshedSession {
  roles: string[];
  name: string | null;
  refreshTokenEnc: string;
  accessTokenEnc: string;
  accessExpiresAt: string;
  refreshExpiresAt: string | null;
  now: string;
}

/** Stores the refreshed tokens and releases the lease, but only if the caller still holds it. */
export async function completeRefresh(db: Db, id: string, lockUntil: string, r: RefreshedSession): Promise<void> {
  const update: Partial<SessionsTable> = {
    roles: JSON.stringify(r.roles),
    refresh_token_enc: r.refreshTokenEnc,
    access_token_enc: r.accessTokenEnc,
    access_expires_at: r.accessExpiresAt,
    refresh_expires_at: r.refreshExpiresAt,
    last_seen_at: r.now,
    refresh_lock_until: null,
  };
  if (r.name) update.name = r.name;
  await db.updateTable('sessions').set(update).where('id', '=', id).where('refresh_lock_until', '=', lockUntil).execute();
}

/** Gives the lease back after a transient IdP failure so the next request can retry. */
export async function releaseRefresh(db: Db, id: string, lockUntil: string): Promise<void> {
  await db
    .updateTable('sessions')
    .set({ refresh_lock_until: null })
    .where('id', '=', id)
    .where('refresh_lock_until', '=', lockUntil)
    .execute();
}

/** Cron cleanup: only records that can no longer be refreshed. Returns how many were removed. */
export async function deleteUnrefreshableSessions(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - SESSION_CLEANUP_NULL_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const result = await db
    .deleteFrom('sessions')
    .where((eb) =>
      eb.or([
        eb.and([eb('refresh_expires_at', 'is not', null), eb('refresh_expires_at', '<', now.toISOString())]),
        eb.and([eb('refresh_expires_at', 'is', null), eb('last_seen_at', '<', cutoff)]),
      ]),
    )
    .executeTakeFirst();
  return Number(result.numDeletedRows ?? 0);
}
