import { z } from 'zod';
import { getDiscovery } from '../auth/discovery';
import type { PartbookConfig } from '../shared/env';
import type { SkuNamePair } from '../domain/csv';
import { upstreamError, upstreamTimeout } from './errors';

/**
 * Read-only client for a partbook server (https://github.com/Team6083/partbook), the parts
 * catalogue the SKU reference list can be filled from. Calls carry a token of ScanTally's own
 * service account (client credentials); a user's token is never forwarded.
 */

/** Limit of each HTTP call. */
export const PARTBOOK_TIMEOUT_MS = 10_000;
/** partbook's largest page. */
const PAGE_SIZE = 200;
/** Stops a server that never ends its list; 10,000 supplier parts is far above any real catalogue. */
const MAX_PAGES = 50;

const FAILED = 'partbook request failed';

const tokenResponse = z.object({ access_token: z.string().min(1) });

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
        signal: AbortSignal.timeout(PARTBOOK_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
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

/** Client credentials grant at the console's own identity provider. */
async function fetchServiceToken(config: PartbookConfig): Promise<string> {
  const discovery = await getDiscovery(config.issuer);
  const res = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(PARTBOOK_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return tokenResponse.parse(await res.json()).access_token;
}

/** Runs one upstream call: logs why it failed (never a token or secret) and turns it into a 502 or 504. */
async function step<T>(name: string, options: PartbookOptions, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const error = err instanceof z.ZodError || err instanceof SyntaxError ? 'invalid body' : err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ msg: 'partbook_error', request_id: options.requestId ?? null, step: name, error }));
    throw timedOut ? upstreamTimeout('partbook did not answer in time') : upstreamError(FAILED);
  }
}
