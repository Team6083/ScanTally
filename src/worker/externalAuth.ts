import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import { OidcBearerAuthenticator, type ApiAuthenticator } from '../auth/externalBearer';
import { apiCallerKind } from '../auth/roles';
import { missingRole, unauthorized } from './errors';

/** Behind an interface so a future hashed API-key authenticator can replace this without route changes. */
export const requireApiRole: MiddlewareHandler<AppBindings> = async (c, next) => {
  const authenticator: ApiAuthenticator = new OidcBearerAuthenticator(c.env);
  const caller = await authenticator.authenticate(c.req.raw);
  const resolved = apiCallerKind(caller.roles, c.env);
  if (!resolved) throw missingRole('Missing required API role');
  c.set('apiCaller', { sub: caller.sub, roles: caller.roles, ...resolved });
  await next();
};

/** The routes a person (user caller) may read: the job list, one job and its summary. */
const USER_READABLE = /^\/api\/v1\/jobs(\/[^/]+(\/summary)?)?$/;

/**
 * Default-deny: user callers reach only USER_READABLE routes, and only with GET or HEAD; service
 * callers reach everything. Anything that is not a service caller is scoped, and a missing caller
 * (the auth middleware did not run) is refused with 401 rather than given service access.
 */
export const restrictUserCallers: MiddlewareHandler<AppBindings> = async (c, next) => {
  const caller = c.get('apiCaller');
  if (!caller) throw unauthorized('Not authenticated');
  if (caller.kind !== 'service') {
    const readOnly = c.req.method === 'GET' || c.req.method === 'HEAD';
    if (!readOnly || !USER_READABLE.test(c.req.path)) throw missingRole('This endpoint needs an API read role');
  }
  await next();
};
