import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppBindings } from './app-context';
import { CSRF_COOKIE } from './consoleAuth';
import { forbidden, unauthorized } from './errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** All state-changing console calls require a per-session CSRF header in addition to SameSite. */
export const csrfCheck: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const session = c.get('session');
    if (!session) throw unauthorized('Not logged in');
    const header = c.req.header('X-CSRF-Token');
    if (!header || header !== session.csrfToken) throw forbidden('Missing or invalid CSRF token');
  }
  await next();
};

/**
 * Double-submit variant for /auth/logout, which must keep working when the session row is gone:
 * the X-CSRF-Token header has to match the st_csrf cookie.
 */
export const csrfCookieCheck: MiddlewareHandler<AppBindings> = async (c, next) => {
  const header = c.req.header('X-CSRF-Token');
  const cookie = getCookie(c, CSRF_COOKIE);
  if (!header || !cookie || header !== cookie) throw forbidden('Missing or invalid CSRF token');
  await next();
};
