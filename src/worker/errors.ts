import type { Context } from 'hono';
import { ZodError } from 'zod';
import { MissingConfigError } from '../shared/env';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Extra data for the `details` member of the error body, e.g. the conflict list of a 409. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function notFound(message = 'Not found'): AppError {
  return new AppError(404, 'not_found', message);
}

export function forbidden(message = 'Forbidden'): AppError {
  return new AppError(403, 'forbidden', message);
}

/** The caller is authenticated but holds none of the roles the operation needs. */
export function missingRole(message = 'Missing required role'): AppError {
  return new AppError(403, 'missing_role', message);
}

/** Business error: the scanner's device record was revoked from the console. */
export function deviceRevoked(): AppError {
  return new AppError(403, 'device_revoked', 'This device has been revoked');
}

export function unauthorized(message = 'Unauthorized'): AppError {
  return new AppError(401, 'unauthenticated', message);
}

export function invalidTransition(message = 'Invalid state transition'): AppError {
  return new AppError(409, 'invalid_transition', message);
}

export function serviceUnavailable(message = 'Service unavailable'): AppError {
  return new AppError(503, 'upstream_unavailable', message);
}

export function upstreamTimeout(message = 'Upstream timed out'): AppError {
  return new AppError(504, 'upstream_timeout', message);
}

/** An upstream service answered, but not usefully (bad status, malformed body, its own failure). */
export function upstreamError(message = 'Upstream request failed'): AppError {
  return new AppError(502, 'upstream_error', message);
}

/** An optional feature this deployment has not configured. */
export function notConfigured(message = 'Not configured'): AppError {
  return new AppError(404, 'not_configured', message);
}

export function badRequest(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

function errorBody(code: string, message: string, details?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

/** One structured log line; request_id ties it to the access log line of the same request. */
function logError(c: Context, msg: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ msg, request_id: c.get('requestId') ?? null, ...fields }));
}

/** Parses the request body, turning malformed JSON into a 400 (other SyntaxErrors stay server errors). */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest('invalid_request', 'Request body is not valid JSON');
  }
}

/** For routes that read the body as text first (size check, optional body); same 400 as readJson. */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('invalid_request', 'Request body is not valid JSON');
  }
}

export function handleError(err: unknown, c: Context): Response {
  if (err instanceof AppError) {
    return c.json(errorBody(err.code, err.message, err.details), err.status as 400);
  }
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return c.json(errorBody('invalid_request', 'Request validation failed', { fields }), 400);
  }
  if (err instanceof MissingConfigError) {
    logError(c, 'config_error', { key: err.key, reason: err.reason ?? 'missing' });
    return c.json(errorBody('config_error', 'Server is misconfigured'), 500);
  }
  logError(c, 'unhandled_error', { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
  return c.json(errorBody('internal_error', 'Internal server error'), 500);
}
