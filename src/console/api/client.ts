import i18next from '../i18n';
import type { ApiErrorBody } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** The `details` member of the error body (e.g. `conflicts` on a 409 promote_conflict). */
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match?.[1] !== undefined ? decodeURIComponent(match[1]) : null;
}

/** Double-submit CSRF cookie set by /auth/callback (see src/worker/consoleAuth.ts CSRF_COOKIE). */
export function csrfToken(): string | null {
  return readCookie('st_csrf');
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let code = 'unknown';
  let message: string = i18next.t('console.errors.requestFailed', { status: res.status });
  let details: Record<string, unknown> = {};
  try {
    const { error } = (await res.json()) as ApiErrorBody;
    code = error.code;
    message = error.message;
    details = error.details ?? {};
  } catch {
    // body wasn't JSON; keep the generic message
  }
  throw new ApiError(res.status, code, message, details);
}

function withCsrf(init: RequestInit): RequestInit {
  const token = csrfToken();
  return {
    ...init,
    headers: { ...init.headers, ...(token ? { 'X-CSRF-Token': token } : {}) },
  };
}

export function apiGet<T>(path: string): Promise<T> {
  return fetch(path, { credentials: 'include' }).then((res) => parseJsonOrThrow<T>(res));
}

function apiWithBody<T>(method: string, path: string, body?: unknown): Promise<T> {
  return fetch(
    path,
    withCsrf({
      method,
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  ).then((res) => parseJsonOrThrow<T>(res));
}

export const apiPost = <T>(path: string, body?: unknown): Promise<T> => apiWithBody<T>('POST', path, body);
export const apiPatch = <T>(path: string, body?: unknown): Promise<T> => apiWithBody<T>('PATCH', path, body);
export const apiPut = <T>(path: string, body?: unknown): Promise<T> => apiWithBody<T>('PUT', path, body);
export const apiDelete = <T>(path: string, body?: unknown): Promise<T> => apiWithBody<T>('DELETE', path, body);

/** POST with a raw text body (CSV import endpoints read c.req.text(), not JSON). */
export function apiPostText<T>(path: string, text: string): Promise<T> {
  return fetch(
    path,
    withCsrf({
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'text/csv' },
      body: text,
    }),
  ).then((res) => parseJsonOrThrow<T>(res));
}

/** Downloads a CSV export endpoint and triggers a browser save. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const res = await fetch(path, { credentials: 'include' });
  if (!res.ok) throw new ApiError(res.status, 'download_failed', i18next.t('console.errors.downloadFailed', { filename }));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
