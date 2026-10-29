import type { Context, MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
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
 * CSRF check for /auth/logout when a session row exists: X-CSRF-Token must match its stored
 * token (constant-time). An empty header never passes.
 */
export function assertLogoutCsrf(c: Context<AppBindings>, sessionCsrfToken: string): void {
  const header = c.req.header('X-CSRF-Token');
  if (!header || !sessionCsrfToken || !safeEqual(header, sessionCsrfToken)) throw forbidden('Missing or invalid CSRF token');
}
