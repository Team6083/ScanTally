import type { Context } from 'hono';
import { ZodError } from 'zod';
import { MissingConfigError } from '../shared/env';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Extra top-level fields for the response body, e.g. the conflict list of a 409. */
    public readonly extra?: Record<string, unknown>,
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

export function unauthorized(message = 'Unauthorized'): AppError {
  return new AppError(401, 'unauthorized', message);
}

export function invalidTransition(message = 'Invalid state transition'): AppError {
  return new AppError(409, 'invalid_transition', message);
}

export function serviceUnavailable(message = 'Service unavailable'): AppError {
  return new AppError(503, 'idp_unavailable', message);
}

export function badRequest(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function handleError(err: unknown, c: Context): Response {
  if (err instanceof AppError) {
    return c.json({ ...errorBody(err.code, err.message), ...err.extra }, err.status as 400);
  }
  if (err instanceof ZodError) {
    return c.json(errorBody('validation_error', err.issues.map((i) => i.message).join('; ')), 400);
  }
  if (err instanceof MissingConfigError) {
    console.error('Invalid configuration:', err.key, err.reason ?? 'missing');
    return c.json(errorBody('config_error', 'Server is misconfigured'), 500);
  }
  console.error('Unhandled error:', err);
  return c.json(errorBody('internal_error', 'Internal server error'), 500);
}
