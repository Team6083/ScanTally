import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createSessionCookie } from '../../src/auth/sessionCookie';
import { deleteUnrefreshableSessions } from '../../src/db/sessions';
import { controlIdp, idpRefreshCalls, seedJob, sessionFor, testDb, type TestSession } from './helpers';

const EXPIRED = -1000;

function get(session: TestSession, path: string) {
  return SELF.fetch(`https://example.com${path}`, { headers: { cookie: session.cookieHeader } });
}

function post(session: TestSession, path: string, body?: unknown) {
  return SELF.fetch(`https://example.com${path}`, {
    method: 'POST',
    headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function sessionRow(id: string) {
  return testDb().selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirst();
}

describe('server-side console sessions', () => {
  it('rejects a cookie whose signature does not verify', async () => {
    const session = await sessionFor('sig-sub', 'Sig', [env.ALLOWED_ROLES]);
    const forged = session.cookieHeader.replace(/\.[^.;]+$/, '.AAAA');
    const res = await SELF.fetch('https://example.com/api/console/me', { headers: { cookie: forged } });
    expect(res.status).toBe(401);
  });

  it('401s when the session row is gone', async () => {
    const session = await sessionFor('gone-sub', 'Gone', [env.ALLOWED_ROLES]);
    await testDb().deleteFrom('sessions').where('id', '=', session.sessionId).execute();
    expect((await get(session, '/api/console/me')).status).toBe(401);
  });

  it('does not call the IdP while the access token is still valid', async () => {
    const session = await sessionFor('fresh-sub', 'Fresh', [env.ALLOWED_ROLES]);
    expect((await get(session, '/api/console/me')).status).toBe(200);
    expect(await idpRefreshCalls(session)).toBe(0);
  });

  it('treats a token inside the 30 second buffer as expired and refreshes it', async () => {
    const session = await sessionFor('buffer-sub', 'Buffer', [env.ALLOWED_ROLES], { accessExpiresInMs: 20_000 });
    expect((await get(session, '/api/console/me')).status).toBe(200);
    expect(await idpRefreshCalls(session)).toBe(1);
    const row = await sessionRow(session.sessionId);
    expect(Date.parse(row?.access_expires_at ?? '') - Date.now()).toBeGreaterThan(200_000);
  });

  it('refreshes an expired access token and stores the rotated refresh token', async () => {
    const session = await sessionFor('rotate-sub', 'Rotate', [env.ALLOWED_ROLES], { accessExpiresInMs: EXPIRED });
    const before = await sessionRow(session.sessionId);
    expect((await get(session, '/api/console/me')).status).toBe(200);
    const after = await sessionRow(session.sessionId);
    expect(after?.refresh_token_enc).not.toBe(before?.refresh_token_enc);
    expect(after?.refresh_expires_at).not.toBeNull();
    expect(after?.name).toBe('Rotate');
    expect(after?.refresh_lock_until).toBeNull();
  });

  it('logs the user out on the first request after expiry when the IdP revoked the session', async () => {
    const session = await sessionFor('revoked-sub', 'Revoked', [env.ALLOWED_ROLES], { accessExpiresInMs: EXPIRED });
    await controlIdp(session, { mode: 'revoked' });
    const res = await get(session, '/api/console/me');
    expect(res.status).toBe(401);
    expect(await sessionRow(session.sessionId)).toBeUndefined();
  });

  it('keeps working on an unexpired access token after an IdP revocation (until it expires)', async () => {
    const session = await sessionFor('grace-sub', 'Grace', [env.ALLOWED_ROLES]);
    await controlIdp(session, { mode: 'revoked' });
    expect((await get(session, '/api/console/me')).status).toBe(200);
  });

  it('rejects a high-risk operation immediately and logs out when the IdP revoked the session', async () => {
    const { job } = await seedJob({ name: 'High risk' });
    const session = await sessionFor('risk-sub', 'Risk', [env.ADMIN_ROLES]);
    await controlIdp(session, { mode: 'revoked' });

    // The access token is still valid, so ordinary calls pass...
    expect((await get(session, '/api/console/me')).status).toBe(200);
    // ...but deleting forces a refresh, which fails.
    const res = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}`, {
      method: 'DELETE',
      headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmName: 'High risk' }),
    });
    expect(res.status).toBe(401);
    expect(await sessionRow(session.sessionId)).toBeUndefined();
    expect(await testDb().selectFrom('jobs').selectAll().where('id', '=', job.id).executeTakeFirst()).toBeDefined();
    expect((await get(session, '/api/console/me')).status).toBe(401);
  });

  it('forces a refresh for high-risk operations even though the access token is valid', async () => {
    const session = await sessionFor('force-sub', 'Force', [env.ADMIN_ROLES]);
    const put = await SELF.fetch('https://example.com/api/console/settings', {
      method: 'PUT',
      headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ locationPrefix: 'LOC-' }),
    });
    expect(put.status).toBe(200);
    expect(await idpRefreshCalls(session)).toBe(1);
  });

  it('does not force a refresh for a CSV preview, only for the commit', async () => {
    const session = await sessionFor('dry-sub', 'Dry', [env.ADMIN_ROLES]);
    const send = (dryRun: string) =>
      SELF.fetch(`https://example.com/api/console/skus/import?dryRun=${dryRun}`, {
        method: 'POST',
        headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': 'text/csv' },
        body: 'sku,name\nSKU-DRY,Dry\n',
      });
    expect((await send('true')).status).toBe(200);
    expect(await idpRefreshCalls(session)).toBe(0);
    expect((await send('false')).status).toBe(200);
    expect(await idpRefreshCalls(session)).toBe(1);
  });

  it('picks up a removed admin role at the next refresh', async () => {
    const session = await sessionFor('demoted-sub', 'Demoted', [env.ADMIN_ROLES], { accessExpiresInMs: EXPIRED });
    await controlIdp(session, { roles: [env.ALLOWED_ROLES] });
    const me = await (await get(session, '/api/console/me')).json<{ isAdmin: boolean; isMember: boolean }>();
    expect(me).toMatchObject({ isAdmin: false, isMember: true });
    expect(JSON.parse((await sessionRow(session.sessionId))?.roles ?? '[]')).toEqual([env.ALLOWED_ROLES, `scantally-console:${env.ALLOWED_ROLES}`]);
  });

  it('applies the refreshed roles to a high-risk operation in the same request', async () => {
    const { job } = await seedJob({ name: 'Demote mid-flight' });
    // Still-valid access token claims admin, but the IdP has already taken the role away.
    const session = await sessionFor('demoted2-sub', 'Demoted2', [env.ADMIN_ROLES]);
    await controlIdp(session, { roles: [env.ALLOWED_ROLES] });
    const res = await post(session, `/api/console/jobs/${job.id}/refreeze`);
    expect(res.status).toBe(403);
  });

  it('returns the stored photo URL on /me', async () => {
    const photoUrl = 'https://idp.example.com/avatars/photo.png';
    const session = await sessionFor('photo-sub', 'Photo', [env.ALLOWED_ROLES], { photoUrl });
    const me = await (await get(session, '/api/console/me')).json<{ photoUrl?: string }>();
    expect(me.photoUrl).toBe(photoUrl);
  });

  it('omits photoUrl on /me when the session has none', async () => {
    const session = await sessionFor('nophoto-sub', 'NoPhoto', [env.ALLOWED_ROLES]);
    const me = await (await get(session, '/api/console/me')).json<Record<string, unknown>>();
    expect(me).not.toHaveProperty('photoUrl');
  });

  it('treats an empty stored photo URL as no photo', async () => {
    const session = await sessionFor('emptyphoto-sub', 'EmptyPhoto', [env.ALLOWED_ROLES], { photoUrl: '' });
    const me = await (await get(session, '/api/console/me')).json<Record<string, unknown>>();
    expect(me).not.toHaveProperty('photoUrl');
  });

  it('keeps the photo URL across a token refresh', async () => {
    const photoUrl = 'https://idp.example.com/avatars/kept.png';
    const session = await sessionFor('keepphoto-sub', 'KeepPhoto', [env.ALLOWED_ROLES], {
      photoUrl,
      accessExpiresInMs: EXPIRED,
    });
    const me = await (await get(session, '/api/console/me')).json<{ photoUrl?: string }>();
    expect(await idpRefreshCalls(session)).toBe(1);
    expect(me.photoUrl).toBe(photoUrl);
    expect((await sessionRow(session.sessionId))?.photo_url).toBe(photoUrl);
  });

  it('answers 503 and keeps the session when the IdP is unreachable', async () => {
    const session = await sessionFor('down-sub', 'Down', [env.ALLOWED_ROLES], { accessExpiresInMs: EXPIRED });
    await controlIdp(session, { mode: 'down' });
    const res = await get(session, '/api/console/me');
    expect(res.status).toBe(503);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('idp_unavailable');
    const row = await sessionRow(session.sessionId);
    expect(row).toBeDefined();
    expect(row?.refresh_lock_until).toBeNull();

    // And it recovers once the IdP does.
    await controlIdp(session, { mode: 'ok' });
    expect((await get(session, '/api/console/me')).status).toBe(200);
  });

  it('calls the IdP once for 10 concurrent requests on one session, and nobody is logged out', async () => {
    const session = await sessionFor('race-sub', 'Race', [env.ALLOWED_ROLES], { accessExpiresInMs: EXPIRED });
    // Slow enough that all ten requests overlap; the mock rejects a replayed (rotated) token.
    await controlIdp(session, { delayMs: 300 });

    const responses = await Promise.all(Array.from({ length: 10 }, () => get(session, '/api/console/me')));
    expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await idpRefreshCalls(session)).toBe(1);
    expect(await sessionRow(session.sessionId)).toBeDefined();
  });

  it('calls the IdP once for concurrent high-risk requests on one session', async () => {
    const { job } = await seedJob({ name: 'Concurrent risk' });
    await post(await sessionFor('x', 'x', [env.ALLOWED_ROLES]), `/api/console/jobs/${job.id}/close`);
    const session = await sessionFor('race2-sub', 'Race2', [env.ADMIN_ROLES]);
    await controlIdp(session, { delayMs: 300 });

    const responses = await Promise.all(Array.from({ length: 5 }, () => post(session, `/api/console/jobs/${job.id}/refreeze`)));
    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect(await idpRefreshCalls(session)).toBe(1);
  });

  it('logout deletes the session and clears the cookies', async () => {
    const session = await sessionFor('logout-sub', 'Logout', [env.ALLOWED_ROLES]);
    const res = await SELF.fetch('https://example.com/auth/logout', {
      method: 'POST',
      headers: { cookie: `${session.cookieHeader}; st_csrf=${session.csrfToken}`, 'x-csrf-token': session.csrfToken },
    });
    expect(res.status).toBe(200);
    expect(await res.json<{ redirectTo: string }>()).toHaveProperty('redirectTo');
    expect(res.headers.get('set-cookie')).toContain('st_session=');
    expect(await sessionRow(session.sessionId)).toBeUndefined();
    expect((await get(session, '/api/console/me')).status).toBe(401);
  });

  it('logout without a session row clears the cookies and does not need CSRF', async () => {
    const { cookieValue } = await createSessionCookie(env.SESSION_SIGNING_KEY);
    const res = await SELF.fetch('https://example.com/auth/logout', {
      method: 'POST',
      headers: { cookie: `st_session=${cookieValue}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json<{ redirectTo: string }>()).toEqual({ redirectTo: env.PUBLIC_BASE_URL });
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('st_session=');
    expect(setCookie).toContain('st_csrf=');
  });

  describe('logout CSRF', () => {
    const logout = (headers: Record<string, string>) =>
      SELF.fetch('https://example.com/auth/logout', { method: 'POST', headers });

    it('rejects a missing header and keeps the session', async () => {
      const session = await sessionFor('logout-nocsrf-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: `${session.cookieHeader}; st_csrf=${session.csrfToken}` });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });

    it("rejects a header that matches the cookie but not the session's stored token", async () => {
      const session = await sessionFor('logout-badcsrf-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: `${session.cookieHeader}; st_csrf=forged`, 'x-csrf-token': 'forged' });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });

    it('rejects a session cookie without the st_csrf cookie or header', async () => {
      const session = await sessionFor('logout-nocookie-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: session.cookieHeader });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });

    it('rejects a header that is a strict prefix of the stored token', async () => {
      const session = await sessionFor('logout-prefix-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken.slice(0, -1) });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });

    it('rejects a header longer than the stored token', async () => {
      const session = await sessionFor('logout-long-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: session.cookieHeader, 'x-csrf-token': `${session.csrfToken}x` });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });

    it('rejects an empty header', async () => {
      const session = await sessionFor('logout-empty-sub', 'Logout', [env.ALLOWED_ROLES]);
      const res = await logout({ cookie: `${session.cookieHeader}; st_csrf=`, 'x-csrf-token': '' });
      expect(res.status).toBe(403);
      expect(await sessionRow(session.sessionId)).toBeDefined();
    });
  });
});

describe('refresh token validation', () => {
  const expired = (sub: string) => sessionFor(sub, sub, [env.ALLOWED_ROLES], { accessExpiresInMs: EXPIRED });

  it('ends the session when the refreshed access token has a different sub', async () => {
    const session = await expired('refresh-sub-a');
    await controlIdp(session, { accessClaims: { sub: 'someone-else' } });
    expect((await get(session, '/api/console/me')).status).toBe(401);
    expect(await sessionRow(session.sessionId)).toBeUndefined();
  });

  it('ends the session when the refreshed access token is malformed', async () => {
    const session = await expired('refresh-malformed');
    await controlIdp(session, { malformedAccess: true });
    expect((await get(session, '/api/console/me')).status).toBe(401);
    expect(await sessionRow(session.sessionId)).toBeUndefined();
  });

  it('ends the session when the refreshed access token has no azp', async () => {
    const session = await expired('refresh-no-azp');
    await controlIdp(session, { accessClaims: { azp: null } });
    expect((await get(session, '/api/console/me')).status).toBe(401);
    expect(await sessionRow(session.sessionId)).toBeUndefined();
  });

  // The JWKS/network-failure case (session kept) is covered in test/unit/refreshTokens.test.ts:
  // the mock IdP's JWKS is already cached in the worker by the time these tests run.
});

describe('session cleanup (cron)', () => {
  it('deletes only sessions that can no longer be refreshed', async () => {
    const db = testDb();
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const now = new Date();
    const mk = async (sub: string, refreshExpiresAt: string | null, lastSeenAt: string) => {
      const s = await sessionFor(sub, sub, [env.ALLOWED_ROLES]);
      await db
        .updateTable('sessions')
        .set({ refresh_expires_at: refreshExpiresAt, last_seen_at: lastSeenAt })
        .where('id', '=', s.sessionId)
        .execute();
      return s.sessionId;
    };
    const iso = (offset: number) => new Date(now.getTime() + offset).toISOString();

    const expiredRefresh = await mk('c1', iso(-hour), iso(0));
    const validRefresh = await mk('c2', iso(hour), iso(-90 * day));
    const nullStale = await mk('c3', null, iso(-31 * day));
    const nullRecent = await mk('c4', null, iso(-29 * day));

    await deleteUnrefreshableSessions(db, now);

    const remaining = new Set((await db.selectFrom('sessions').select('id').execute()).map((r) => r.id));
    expect(remaining.has(expiredRefresh)).toBe(false);
    expect(remaining.has(nullStale)).toBe(false);
    // A refreshable session is never expired by age alone, however long ago it was last seen.
    expect(remaining.has(validRefresh)).toBe(true);
    expect(remaining.has(nullRecent)).toBe(true);
  });
});
