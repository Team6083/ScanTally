import { env } from 'cloudflare:test';
import { createDb } from '../../src/db/client';
import { createJob } from '../../src/db/jobs';
import type { GeneralAccess } from '../../src/db/schema';
import { insertSession } from '../../src/db/sessions';
import { encryptToken } from '../../src/auth/scannerToken';
import { createSessionCookie } from '../../src/auth/sessionCookie';

export function testDb() {
  return createDb(env.DB);
}

export async function seedJob(
  overrides: Partial<{
    name: string;
    normalizeUpcEan: boolean;
    skuResolution: boolean;
    locationSwitching: boolean;
    duplicateWarning: boolean;
    quantityInput: boolean;
    /** Who creates and owns the job. */
    ownerSub: string;
    ownerName: string;
    /**
     * Defaults to 'edit' (every member may edit) so tests that act as arbitrary members keep working.
     * Pass 'off' for a private job, the state a job created through the API starts in.
     */
    generalAccess: GeneralAccess;
  }> = {},
) {
  const db = testDb();
  const now = new Date().toISOString();
  const created = await createJob(env.DB, db, {
    name: overrides.name ?? 'Test Job',
    description: null,
    normalizeUpcEan: overrides.normalizeUpcEan ?? false,
    skuResolution: overrides.skuResolution,
    locationSwitching: overrides.locationSwitching,
    duplicateWarning: overrides.duplicateWarning,
    quantityInput: overrides.quantityInput,
    createdBySub: overrides.ownerSub ?? 'test-sub',
    createdByName: overrides.ownerName ?? 'Test User',
    tokenEncKey: env.TOKEN_ENC_KEY,
    now,
  });
  const generalAccess = overrides.generalAccess ?? 'edit';
  if (generalAccess !== 'off') {
    await db.updateTable('jobs').set({ general_access: generalAccess }).where('id', '=', created.job.id).execute();
    created.job.general_access = generalAccess;
  }
  return created;
}

export interface TestSession {
  cookieHeader: string;
  csrfToken: string;
  sessionId: string;
  /** Key of this session's state in the mock IdP (see global-setup.ts). */
  idpKey: string;
}

interface IdpControl {
  mode?: 'ok' | 'revoked' | 'down';
  roles?: string[];
  delayMs?: number;
  /** Claims in the ID token issued at login (null removes the claim). */
  name?: string | null;
  picture?: string | null;
  avatarUrl?: string | null;
  /** Extra/overriding claims for the tokens issued at login (a key set to null is removed). */
  idClaims?: Record<string, unknown>;
  accessClaims?: Record<string, unknown>;
  malformedAccess?: boolean;
}

/** Steers how the mock IdP answers this session's refresh requests. */
export async function controlIdp(session: Pick<TestSession, 'idpKey'>, control: IdpControl): Promise<void> {
  await fetch(`${env.OIDC_ISSUER}/__control`, {
    method: 'POST',
    body: JSON.stringify({ key: session.idpKey, ...control }),
  });
}

/** How many refresh calls the mock IdP has received for this session. */
export async function idpRefreshCalls(session: TestSession): Promise<number> {
  const res = await fetch(`${env.OIDC_ISSUER}/__stats?key=${session.idpKey}`);
  return (await res.json<{ calls: number }>()).calls;
}

/**
 * Creates a server-side console session directly (bypassing the OIDC redirect dance). By default
 * the access token is valid for an hour, so requests never reach the IdP; pass accessExpiresInMs
 * (negative for already expired) to exercise the refresh path against the mock IdP.
 */
export async function sessionFor(
  sub: string,
  name: string,
  roles: string[],
  options: { accessExpiresInMs?: number; photoUrl?: string | null } = {},
): Promise<TestSession> {
  const csrfToken = crypto.randomUUID();
  const idpKey = crypto.randomUUID();
  const { cookieValue, sessionId } = await createSessionCookie(env.SESSION_SIGNING_KEY);
  const now = new Date();
  await insertSession(testDb(), {
    id: sessionId,
    sub,
    name,
    photo_url: options.photoUrl ?? null,
    roles: JSON.stringify(roles),
    refresh_token_enc: await encryptToken(`rt|${sub}|${roles.join(',')}|0|${idpKey}`, env.TOKEN_ENC_KEY),
    access_token_enc: await encryptToken('test-access-token', env.TOKEN_ENC_KEY),
    access_expires_at: new Date(now.getTime() + (options.accessExpiresInMs ?? 60 * 60 * 1000)).toISOString(),
    csrf_token: csrfToken,
    created_at: now.toISOString(),
    last_seen_at: now.toISOString(),
    refresh_expires_at: null,
    refresh_lock_until: null,
  });
  return { cookieHeader: `st_session=${cookieValue}`, csrfToken, sessionId, idpKey };
}
