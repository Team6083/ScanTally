import type { Db } from './client';

export const LOCATION_PREFIX_KEY = 'location_prefix';
export const DEFAULT_LOCATION_PREFIX = 'LOC-';

export async function getSetting(db: Db, key: string): Promise<string | undefined> {
  const row = await db.selectFrom('settings').select('value').where('key', '=', key).executeTakeFirst();
  return row?.value;
}

export async function setSetting(db: Db, key: string, value: string): Promise<void> {
  await db
    .insertInto('settings')
    .values({ key, value })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
    .execute();
}

export async function getLocationPrefix(db: Db): Promise<string> {
  return (await getSetting(db, LOCATION_PREFIX_KEY)) ?? DEFAULT_LOCATION_PREFIX;
}

export async function listAllSettings(db: Db): Promise<Record<string, string>> {
  const rows = await db.selectFrom('settings').selectAll().execute();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
