import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';

/**
 * Logs method/path/status/duration and the job ID (once auth has resolved one) instead of any
 * credential. Never logs the query string or body, since scanner tokens can travel there.
 */
export const requestLogging: MiddlewareHandler<AppBindings> = async (c, next) => {
  const start = Date.now();
  const { pathname } = new URL(c.req.url);
  await next();
  console.log(
    JSON.stringify({
      method: c.req.method,
      path: pathname,
      status: c.res.status,
      durationMs: Date.now() - start,
      jobId: c.get('logJobId') ?? null,
    }),
  );
};
