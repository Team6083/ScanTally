import { deleteCookie, getCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppBindings, ConsoleSession } from './app-context';
import { readSessionCookie } from '../auth/sessionCookie';
import { decryptToken, encryptToken } from '../auth/scannerToken';
import { refreshTokens } from '../auth/oidcConsole';
import { claimRefresh, completeRefresh, deleteSession, getSession, releaseRefresh, touchSession } from '../db/sessions';
import type { SessionsTable } from '../db/schema';
import { serviceUnavailable, unauthorized, upstreamTimeout } from './errors';

export const SESSION_COOKIE = 'st_session';
export const CSRF_COOKIE = 'st_csrf';

/** An access token this close to expiring is treated as expired. */
const ACCESS_BUFFER_MS = 30_000;
/** How long one request may hold the refresh lease before another may take over. */
const REFRESH_LEASE_MS = 15_000;
const WAIT_POLL_MS = 100;
/** last_seen_at only drives cleanup of sessions with no known refresh expiry, so it need not be exact. */
const LAST_SEEN_THROTTLE_MS = 5 * 60_000;

function toConsoleSession(row: SessionsTable): ConsoleSession {
  return {
    sub: row.sub,
    name: row.name,
    photoUrl: row.photo_url || undefined,
    roles: JSON.parse(row.roles) as string[],
    csrfToken: row.csrf_token,
  };
}

export function clearSessionCookies(c: Context<AppBindings>): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  deleteCookie(c, CSRF_COOKIE, { path: '/' });
}

/** Revoked or expired at the IdP: drop the session and make the browser forget the cookie. */
async function endSession(c: Context<AppBindings>, id: string, message: string): Promise<never> {
  await deleteSession(c.get('db'), id);
  clearSessionCookies(c);
  throw unauthorized(message);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns a session row whose access token is valid (30 s buffer), refreshing against the IdP when
 * needed or when `force` is set. At most one request refreshes at a time: the winner of the
 * conditional UPDATE in claimRefresh() calls the IdP, everyone else polls the row until the
 * winner's result lands. That keeps refresh-token rotation from logging users out by accident.
 *
 * Failure modes: IdP rejects the refresh token -> session deleted, 401. IdP unreachable or 5xx ->
 * 503 and the session is left intact.
 */
async function ensureFresh(c: Context<AppBindings>, row: SessionsTable, force: boolean): Promise<SessionsTable> {
  const db = c.get('db');
  const startedAt = Date.now();
  const expiryWhenAsked = row.access_expires_at;
  let current = row;

  for (;;) {
    const now = Date.now();
    // A forced refresh is satisfied once anyone has refreshed since the caller loaded the row.
    const needed = (force && current.access_expires_at === expiryWhenAsked) || Date.parse(current.access_expires_at) - ACCESS_BUFFER_MS <= now;
    if (!needed) {
      if (now - Date.parse(current.last_seen_at) > LAST_SEEN_THROTTLE_MS) {
        await touchSession(db, current.id, new Date(now).toISOString());
      }
      return current;
    }

    const lockUntil = new Date(now + REFRESH_LEASE_MS).toISOString();
    if (await claimRefresh(db, current.id, current.access_expires_at, lockUntil, new Date(now).toISOString())) {
      return performRefresh(c, current, lockUntil);
    }

    // Someone else holds the lease (or refreshed already): wait, then look at the row again.
    if (Date.now() - startedAt > REFRESH_LEASE_MS * 2) throw upstreamTimeout('Timed out waiting for the identity provider');
    await sleep(WAIT_POLL_MS);
    const latest = await getSession(db, current.id);
    if (!latest) {
      clearSessionCookies(c);
      throw unauthorized('Session ended');
    }
    current = latest;
  }
}

async function performRefresh(c: Context<AppBindings>, row: SessionsTable, lockUntil: string): Promise<SessionsTable> {
  const db = c.get('db');
  let refreshToken: string;
  try {
    refreshToken = await decryptToken(row.refresh_token_enc, c.env.TOKEN_ENC_KEY);
  } catch {
    return endSession(c, row.id, 'Session is no longer valid');
  }

  const result = await refreshTokens(c.env, refreshToken);
  if (!result.ok) {
    if (result.reason === 'rejected') return endSession(c, row.id, 'Session was ended at the identity provider');
    await releaseRefresh(db, row.id, lockUntil);
    throw serviceUnavailable('The identity provider is unreachable; try again shortly');
  }
  if (result.identity.sub !== row.sub) return endSession(c, row.id, 'Session was ended at the identity provider');

  const now = new Date().toISOString();
  const updates = {
    roles: result.identity.roles,
    name: result.nameFromIdToken,
    refreshTokenEnc: await encryptToken(result.tokens.refreshToken, c.env.TOKEN_ENC_KEY),
    accessTokenEnc: await encryptToken(result.tokens.accessToken, c.env.TOKEN_ENC_KEY),
    accessExpiresAt: result.tokens.accessExpiresAt,
    refreshExpiresAt: result.tokens.refreshExpiresAt,
    now,
  };
  await completeRefresh(db, row.id, lockUntil, updates);

  return {
    ...row,
    roles: JSON.stringify(updates.roles),
    name: updates.name ?? row.name,
    refresh_token_enc: updates.refreshTokenEnc,
    access_token_enc: updates.accessTokenEnc,
    access_expires_at: updates.accessExpiresAt,
    refresh_expires_at: updates.refreshExpiresAt,
    last_seen_at: now,
    refresh_lock_until: null,
  };
}

/**
 * Populates c.set('session', ...) from the session cookie. Validates the cookie signature, loads
 * the session from D1, and refreshes against the IdP when the access token has (nearly) expired,
 * which is how a revocation at the IdP, or a role change, reaches us.
 */
export const requireConsoleSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) throw unauthorized('Not logged in');

  const id = await readSessionCookie(cookie, c.env.SESSION_SIGNING_KEY);
  if (!id) throw unauthorized('Session invalid');

  const row = await getSession(c.get('db'), id);
  if (!row) {
    clearSessionCookies(c);
    throw unauthorized('Session expired or revoked');
  }

  const fresh = await ensureFresh(c, row, false);
  c.set('sessionId', fresh.id);
  c.set('session', toConsoleSession(fresh));
  await next();
};

/**
 * Forces a refresh against the IdP right now, regardless of access token expiry, and replaces the
 * request's session (roles included) with the result. Throws 401 (session deleted) if the IdP
 * refuses, 503 if it cannot be reached. Used before high-risk operations.
 */
export async function reauthenticate(c: Context<AppBindings>): Promise<void> {
  const id = c.get('sessionId');
  const row = id ? await getSession(c.get('db'), id) : undefined;
  if (!id || !row) {
    clearSessionCookies(c);
    throw unauthorized('Session expired or revoked');
  }
  const fresh = await ensureFresh(c, row, true);
  c.set('session', toConsoleSession(fresh));
}
