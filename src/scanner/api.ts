import type { ApiErrorBody, EventsResponse, MappingResponse, QueuedEvent, SessionResponse, StateResponse } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let code = 'unknown';
  let message = `Request failed with status ${res.status}`;
  let details: Record<string, unknown> | undefined;
  try {
    const body = (await res.json()) as ApiErrorBody;
    code = body.error.code;
    message = body.error.message;
    details = body.error.details;
  } catch {
    // body wasn't JSON; keep the generic message
  }
  throw new ApiError(res.status, code, message, details);
}

export function postSession(
  token: string,
  deviceId: string,
  scannerName: string,
): Promise<SessionResponse> {
  return fetch('/api/scan/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, deviceId, scannerName, userAgent: navigator.userAgent.slice(0, 500) }),
  }).then((res) => parseJsonOrThrow<SessionResponse>(res));
}

/** Pure so the exact wire format (incl. groupId) can be unit-tested. */
export function buildEventsBody(token: string, deviceId: string, events: QueuedEvent[]) {
  return {
    token,
    deviceId,
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      barcode: e.barcode,
      quantity: e.quantity,
      location: e.location,
      voidsEventId: e.voidsEventId,
      groupId: e.groupId,
      clientScannedAt: e.clientScannedAt,
    })),
  };
}

export function postEvents(
  token: string,
  deviceId: string,
  events: QueuedEvent[],
): Promise<EventsResponse> {
  return fetch('/api/scan/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildEventsBody(token, deviceId, events)),
  }).then((res) => parseJsonOrThrow<EventsResponse>(res));
}

export function getState(token: string, deviceId: string): Promise<StateResponse> {
  const params = new URLSearchParams({ token, deviceId });
  return fetch(`/api/scan/state?${params.toString()}`).then((res) => parseJsonOrThrow<StateResponse>(res));
}

export function postMapping(token: string, deviceId: string, barcode: string, sku: string, location?: string): Promise<MappingResponse> {
  return fetch('/api/scan/mappings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, deviceId, barcode, sku, location }),
  }).then((res) => parseJsonOrThrow<MappingResponse>(res));
}
