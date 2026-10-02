import { env } from 'cloudflare:test';
import { createDb } from '../../src/db/client';
import { createJob } from '../../src/db/jobs';
import { encryptJwe } from '../../src/auth/sessionJwe';

export function testDb() {
  return createDb(env.DB);
}

export async function seedJob(overrides: Partial<{ name: string; normalizeUpcEan: boolean }> = {}) {
  const db = testDb();
  const now = new Date().toISOString();
  return createJob(env.DB, db, {
    name: overrides.name ?? 'Test Job',
    description: null,
    normalizeUpcEan: overrides.normalizeUpcEan ?? false,
    createdBySub: 'test-sub',
    createdByName: 'Test User',
    tokenEncKey: env.TOKEN_ENC_KEY,
    now,
  });
}

export interface TestSession {
  cookieHeader: string;
  csrfToken: string;
}

/** Builds a valid console session directly (bypassing the OIDC redirect dance) for route tests. */
export async function sessionFor(sub: string, name: string, roles: string[]): Promise<TestSession> {
  const csrfToken = crypto.randomUUID();
  const jwe = await encryptJwe({ sub, name, roles, csrf: csrfToken }, env.SESSION_SECRET, '8h');
  return { cookieHeader: `st_session=${jwe}`, csrfToken };
}
