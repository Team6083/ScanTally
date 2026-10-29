import type { Context, MiddlewareHandler } from 'hono';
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

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i += 1) diff |= x[i]! ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * CSRF check for /auth/logout, which must keep working when the session row is gone. With a
 * session, X-CSRF-Token has to match its stored token; without one, it has to match the st_csrf
 * cookie (double submit). An empty header never passes.
 */
export function assertLogoutCsrf(c: Context<AppBindings>, sessionCsrfToken: string | undefined): void {
  const header = c.req.header('X-CSRF-Token');
  const expected = sessionCsrfToken ?? getCookie(c, CSRF_COOKIE);
  if (!header || !expected || !safeEqual(header, expected)) throw forbidden('Missing or invalid CSRF token');
}
