import { z } from 'zod';
import { getDiscovery } from '../auth/discovery';
import type { PartbookConfig } from '../shared/env';
import type { SkuNamePair } from '../domain/csv';
import { AppError, serviceUnavailable, upstreamTimeout } from './errors';

/**
 * Read-only client for a partbook server (https://github.com/Team6083/partbook), the parts
 * catalogue the SKU reference list can be filled from. Calls carry a token of ScanTally's own
 * service account (client credentials); a user's token is never forwarded.
 */

/** partbook's largest page. */
const PAGE_SIZE = 200;
/** Stops a server that never ends its list; 10,000 supplier parts is far above any real catalogue. */
const MAX_PAGES = 50;

const FAILED = 'partbook request failed';

const tokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.number().optional() });

/** Service tokens by issuer and client, reused within an isolate until shortly before they expire. */
const tokenCache = new Map<string, { token: string; renewAt: number }>();
const TOKEN_RENEW_MARGIN_MS = 30_000;
const tokenCacheKey = (config: PartbookConfig) => JSON.stringify([config.issuer, config.clientId]);

/** A non-2xx answer. */
class StatusError extends Error {
  constructor(readonly status: number) {
    super(`status ${status}`);
  }
}

/** The fields used of GET /api/v1/supplier-parts?include=part; unknown fields are ignored. */
const supplierPartPage = z.object({
  items: z.array(
    z.object({
      sku: z.string().nullable(),
      part: z.object({ name: z.string(), status: z.string() }),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export interface PartbookSkus {
  /** Distinct SKU and part name pairs. A SKU sold for several parts appears once per part name. */
  rows: SkuNamePair[];
  /** Active supplier parts left out because partbook has only a URL for them. */
  withoutSku: number;
}

interface PartbookOptions {
  /** Used for partbook only (e.g. a VPC binding's fetch); the identity provider is always called directly. */
  fetchImpl?: typeof fetch;
  requestId?: string;
}

/** Lists the supplier SKUs of every active part. Fails as a whole rather than returning part of the list. */
export async function fetchPartbookSkus(config: PartbookConfig, options: PartbookOptions = {}): Promise<PartbookSkus> {
  const token = await step('token', options, () => fetchServiceToken(config));
  const partbookFetch = options.fetchImpl ?? fetch;

  const rows = new Map<string, SkuNamePair>();
  let withoutSku = 0;
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ status: 'active', include: 'part', limit: String(PAGE_SIZE) });
    if (cursor !== null) query.set('cursor', cursor);
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${token}` };
    if (options.requestId) headers['X-Request-ID'] = options.requestId;

    const body = await step('supplier_parts', options, async () => {
      const res = await partbookFetch(`${config.baseUrl}/api/v1/supplier-parts?${query}`, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      // Not retried here: the next request signs in anew.
      if (res.status === 401) tokenCache.delete(tokenCacheKey(config));
      if (!res.ok) throw new StatusError(res.status);
      return supplierPartPage.parse(await res.json());
    });

    for (const item of body.items) {
      // A supplier part stays active when only its part was deactivated.
      if (item.part.status !== 'active') continue;
      const sku = item.sku?.trim() ?? '';
      if (sku === '') {
        withoutSku += 1;
        continue;
      }
      const name = item.part.name.trim();
      rows.set(JSON.stringify([sku, name]), { sku, name });
    }
    if (body.nextCursor === null) return { rows: [...rows.values()], withoutSku };
    cursor = body.nextCursor;
  }
  return step('supplier_parts', options, () => Promise.reject(new Error(`more than ${MAX_PAGES} pages`)));
}

/** Client credentials grant at the console's own identity provider, or the cached token of an earlier one. */
async function fetchServiceToken(config: PartbookConfig): Promise<string> {
  const key = tokenCacheKey(config);
  const cached = tokenCache.get(key);
  if (cached && Date.now() < cached.renewAt) return cached.token;

  const discovery = await getDiscovery(config.issuer, config.timeoutMs);
  const requestedAt = Date.now();
  const res = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${btoa(`${formEncode(config.clientId)}:${formEncode(config.clientSecret)}`)}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!res.ok) throw new StatusError(res.status);
  const { access_token: token, expires_in: expiresIn } = tokenResponse.parse(await res.json());
  // Without a lifetime the token is used once.
  tokenCache.set(key, { token, renewAt: requestedAt + (expiresIn ?? 0) * 1000 - TOKEN_RENEW_MARGIN_MS });
  return token;
}

/** client_secret_basic form-encodes the ID and secret before joining them (RFC 6749, section 2.3.1). */
function formEncode(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice('v='.length);
}

/**
 * Runs one upstream call: logs why it failed (never a token or secret) and turns it into a 504 for a
 * timeout, a 500 when partbook calls our request invalid (our bug), and a 503 for anything else.
 */
async function step<T>(name: 'token' | 'supplier_parts', options: PartbookOptions, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const error = err instanceof z.ZodError || err instanceof SyntaxError ? 'invalid body' : err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ msg: 'partbook_error', request_id: options.requestId ?? null, step: name, error }));
    if (timedOut) throw upstreamTimeout('partbook did not answer in time');
    // The token endpoint also answers 400 for wrong credentials, which is a configuration problem.
    if (name === 'supplier_parts' && err instanceof StatusError && err.status === 400) {
      throw new AppError(500, 'internal_error', 'Internal server error');
    }
    throw serviceUnavailable(FAILED);
  }
}
