import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import { OidcBearerAuthenticator, type ApiAuthenticator } from '../auth/externalBearer';

/** Behind an interface so a future hashed API-key authenticator can replace this without route changes. */
export const requireApiRole: MiddlewareHandler<AppBindings> = async (c, next) => {
  const authenticator: ApiAuthenticator = new OidcBearerAuthenticator(c.env);
  await authenticator.authenticate(c.req.raw);
  await next();
};
