import type { MiddlewareHandler } from 'hono';
import { parseCorsOrigins } from '../shared/env';
import type { AppBindings } from './app-context';

const ALLOW_METHODS = 'GET, HEAD, OPTIONS';
const ALLOW_HEADERS = 'Authorization, Content-Type, X-Request-ID';
const EXPOSE_HEADERS = 'X-App-Version, X-App-Commit, X-Request-ID';
const MAX_AGE_SECONDS = '600';

/**
 * Opt-in CORS for the external API (CORS_ALLOWED_ORIGINS; unset = this middleware does nothing).
 * Hand-written rather than hono/cors because the headers must be set on the response AFTER next():
 * errors thrown by requireApiRole/handlers are turned into a fresh response by onError, which would
 * drop headers set before next(). Credentials are never allowed, so "*" is safe.
 */
export const externalCors: MiddlewareHandler<AppBindings> = async (c, next) => {
  const allowed = parseCorsOrigins(c.env.CORS_ALLOWED_ORIGINS);
  if (allowed === null) return next();

  const origin = c.req.header('origin');
  // "*" mode always answers the same way (so nothing varies by Origin); list mode grants only matches.
  const grant = allowed === 'any' || (origin !== undefined && allowed.includes(origin));
  const apply = (headers: Headers) => {
    if (allowed !== 'any') headers.append('Vary', 'Origin');
    if (grant) {
      headers.set('Access-Control-Allow-Origin', allowed === 'any' ? '*' : origin!);
      headers.set('Access-Control-Expose-Headers', EXPOSE_HEADERS);
    }
  };

  // A preflight needs no token, so it is answered here, before requireApiRole.
  if (c.req.method === 'OPTIONS' && origin !== undefined) {
    const headers = new Headers();
    apply(headers);
    if (grant) {
      headers.set('Access-Control-Allow-Methods', ALLOW_METHODS);
      headers.set('Access-Control-Allow-Headers', ALLOW_HEADERS);
      headers.set('Access-Control-Max-Age', MAX_AGE_SECONDS);
    }
    return new Response(null, { status: 204, headers });
  }

  await next();
  apply(c.res.headers);
};
