import { getCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import type { JWTPayload } from 'jose';
import { decryptJwe } from '../auth/sessionJwe';
import { unauthorized } from './errors';

export const SESSION_COOKIE = 'st_session';
export const CSRF_COOKIE = 'st_csrf';

interface SessionPayload extends JWTPayload {
  sub: string;
  name: string;
  roles: string[];
  csrf: string;
}

/** Populates c.set('session', ...) from the session cookie; 401s if missing or invalid. */
export const requireConsoleSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) throw unauthorized('Not logged in');

  let payload: SessionPayload;
  try {
    payload = await decryptJwe<SessionPayload>(cookie, c.env.SESSION_SECRET);
  } catch {
    throw unauthorized('Session expired or invalid');
  }

  c.set('session', { sub: payload.sub, name: payload.name, roles: payload.roles, csrfToken: payload.csrf });
  await next();
};
