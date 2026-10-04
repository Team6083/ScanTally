import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './app-context';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'";

// The admin console (Chakra UI/Emotion) injects <style> tags at runtime, which strict style-src
// blocks. Only style-src is relaxed, and only for /app; script-src stays locked to 'self' there
// too, and /s/* + /api/* keep the fully strict CSP above.
const CONSOLE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; img-src 'self' https: data:";

export const securityHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.header('Content-Security-Policy', c.req.path.startsWith('/app') ? CONSOLE_CSP : CSP);
  c.header('X-Content-Type-Options', 'nosniff');
};

/** The console is an internal admin tool; keep it out of search indexes. */
export const consoleRouteHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  c.header('X-Robots-Tag', 'noindex');
};

/** Scanner routes never want to leak the join token via Referer, or be indexed. */
export const scannerRouteHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex');
};
