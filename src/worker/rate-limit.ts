import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';
import { AppError } from './errors';

export function clientIp(req: Request): string {
  return req.headers.get('CF-Connecting-IP') ?? 'unknown';
}

/** Applied to all of /api/scan/*: default 120 requests/min per IP. */
export const scanRateLimit: MiddlewareHandler<AppBindings> = async (c, next) => {
  const ip = clientIp(c.req.raw);
  const { success } = await c.env.RATE_LIMIT_SCAN.limit({ key: ip });
  if (!success) {
    throw new AppError(429, 'rate_limited', 'Too many requests');
  }
  await next();
};

/** Call when a scanner token/device lookup fails: default 10/min per IP, then 429. */
export async function enforceBadTokenRateLimit(env: Pick<AppBindings['Bindings'], 'RATE_LIMIT_BAD_TOKEN'>, req: Request): Promise<void> {
  const ip = clientIp(req);
  const { success } = await env.RATE_LIMIT_BAD_TOKEN.limit({ key: ip });
  if (!success) {
    throw new AppError(429, 'rate_limited', 'Too many invalid token attempts');
  }
}
