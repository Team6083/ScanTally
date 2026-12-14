import { sql } from 'kysely';
import type { Db } from './client';
import type { UsersTable } from './schema';

export const USER_SEARCH_LIMIT = 20;

export interface UserProfile {
  sub: string;
  name: string;
  photoUrl: string | null;
}

/** Records who someone is, on every login, so others can find them in the share dialog. */
export async function upsertUser(db: Db, user: { sub: string; name: string; photoUrl: string | null; now: string }): Promise<void> {
  await db
    .insertInto('users')
    .values({ sub: user.sub, name: user.name, photo_url: user.photoUrl, last_login_at: user.now })
    .onConflict((oc) =>
      oc.column('sub').doUpdateSet({ name: user.name, photo_url: user.photoUrl, last_login_at: user.now }),
    )
    .execute();
}

export async function getUser(db: Db, sub: string): Promise<UsersTable | undefined> {
  return db.selectFrom('users').selectAll().where('sub', '=', sub).executeTakeFirst();
}

export async function getUsersBySubs(db: Db, subs: string[]): Promise<Map<string, UsersTable>> {
  const unique = [...new Set(subs)];
  if (unique.length === 0) return new Map();
  const rows = await db.selectFrom('users').selectAll().where('sub', 'in', unique).execute();
  return new Map(rows.map((r) => [r.sub, r]));
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Case-insensitive name search; an empty query returns nothing. */
export async function searchUsers(db: Db, q: string): Promise<UserProfile[]> {
  const term = q.trim();
  if (term.length === 0) return [];
  const rows = await db
    .selectFrom('users')
    .select(['sub', 'name', 'photo_url'])
    .where(sql<boolean>`name LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`)
    .orderBy('name')
    .limit(USER_SEARCH_LIMIT)
    .execute();
  return rows.map((r) => ({ sub: r.sub, name: r.name, photoUrl: r.photo_url }));
}
