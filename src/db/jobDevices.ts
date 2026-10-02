import type { Db } from './client';
import type { JobDevicesTable } from './schema';

export async function getDevice(db: Db, jobId: string, deviceId: string): Promise<JobDevicesTable | undefined> {
  return db
    .selectFrom('job_devices')
    .selectAll()
    .where('job_id', '=', jobId)
    .where('device_id', '=', deviceId)
    .executeTakeFirst();
}

export async function listDevices(db: Db, jobId: string): Promise<JobDevicesTable[]> {
  return db.selectFrom('job_devices').selectAll().where('job_id', '=', jobId).orderBy('first_seen_at', 'asc').execute();
}

/** Registers a new device or refreshes an existing one's name/user-agent/last-seen. */
export async function upsertDeviceOnJoin(
  db: Db,
  params: { jobId: string; deviceId: string; scannerName: string; userAgent: string | null; now: string },
): Promise<void> {
  await db
    .insertInto('job_devices')
    .values({
      job_id: params.jobId,
      device_id: params.deviceId,
      scanner_name: params.scannerName,
      user_agent: params.userAgent,
      first_seen_at: params.now,
      last_seen_at: params.now,
      revoked_at: null,
    })
    .onConflict((oc) =>
      oc.columns(['job_id', 'device_id']).doUpdateSet({
        scanner_name: params.scannerName,
        user_agent: params.userAgent,
        last_seen_at: params.now,
      }),
    )
    .execute();
}

export async function touchDeviceLastSeen(db: Db, jobId: string, deviceId: string, now: string): Promise<void> {
  await db
    .updateTable('job_devices')
    .set({ last_seen_at: now })
    .where('job_id', '=', jobId)
    .where('device_id', '=', deviceId)
    .execute();
}

export async function revokeDevice(db: Db, jobId: string, deviceId: string, now: string): Promise<void> {
  await db
    .updateTable('job_devices')
    .set({ revoked_at: now })
    .where('job_id', '=', jobId)
    .where('device_id', '=', deviceId)
    .execute();
}
