import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'";

export const securityHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.header('Content-Security-Policy', CSP);
  c.header('X-Content-Type-Options', 'nosniff');
};

/** Scanner routes never want to leak the join token via Referer, or be indexed. */
export const scannerRouteHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex');
};
