import type { MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import type { AppBindings } from './app-context';

export const REQUEST_ID_HEADER = 'X-Request-ID';
export const APP_VERSION_HEADER = 'X-App-Version';
export const APP_COMMIT_HEADER = 'X-App-Commit';

/** Shown when the deploy did not inject APP_VERSION / APP_COMMIT (local dev, tests without them). */
const UNKNOWN_BUILD = 'unknown';

/** A caller-supplied ID is only echoed if it is short and plain, so it cannot forge log content. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(header: string | null): string {
  return header !== null && SAFE_REQUEST_ID.test(header) ? header : crypto.randomUUID();
}

/**
 * Outermost middleware. Reads X-Request-ID (or generates one), stamps X-Request-ID, X-App-Version
 * and X-App-Commit on every response, and writes one `http_request` access log line per request:
 * method, route pattern (never the raw path, which carries IDs and scanner tokens), status,
 * duration_ms and request_id, plus the job ID once scanner auth resolved one. Never logs the query
 * string, headers or body, since scanner tokens can travel there.
 */
export const requestObservability: MiddlewareHandler<AppBindings> = async (c, next) => {
  const start = Date.now();
  const requestId = resolveRequestId(c.req.header(REQUEST_ID_HEADER) ?? null);
  c.set('requestId', requestId);
  try {
    await next();
  } finally {
    c.header(REQUEST_ID_HEADER, requestId);
    c.header(APP_VERSION_HEADER, c.env.APP_VERSION || UNKNOWN_BUILD);
    c.header(APP_COMMIT_HEADER, c.env.APP_COMMIT || UNKNOWN_BUILD);
    // Only the catch-all middleware matched: no real route, so there is no pattern to report.
    const matched = routePath(c, -1);
    const logJobId = c.get('logJobId');
    console.log(
      JSON.stringify({
        msg: 'http_request',
        method: c.req.method,
        route: matched === '/*' || matched === '*' ? 'unmatched' : matched,
        status: c.res.status,
        duration_ms: Math.round(Date.now() - start),
        request_id: requestId,
        ...(logJobId ? { jobId: logJobId } : {}),
      }),
    );
  }
};
