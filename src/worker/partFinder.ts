import { z } from 'zod';
import { upstreamError, upstreamTimeout } from './errors';

/**
 * Client for an external part-finder server (https://github.com/Team6083/part-finder), which looks
 * up robotics parts by SKU, UPC/EAN barcode or product URL. Called only from the Worker so the API
 * key never reaches the browser.
 */

/**
 * part-finder stops *starting* store requests after its UPC budget (30 s by default), but requests
 * already in flight can run on, so allow well past the budget.
 */
export const PART_FINDER_TIMEOUT_MS = 45_000;

/** What GET /api/v1/lookup answers on success (part-finder's api/openapi.yaml); unknown fields are ignored. */
const lookupResponse = z.object({
  items: z.array(
    z.object({
      status: z.string(),
      name: z.string().optional().default(''),
      sku: z.string().optional().default(''),
      price: z.string().optional().default(''),
      inStock: z.boolean().nullable().optional().default(null),
      stockStatus: z.string().optional().default(''),
      url: z.string().optional().default(''),
      fetchedAt: z.string().nullable().optional().default(null),
      stale: z.boolean().optional().default(false),
    }),
  ),
});

/** A failed lookup is an HTTP error with this body. */
const errorResponse = z.object({ error: z.object({ code: z.string() }) });

export interface PartMatch {
  sku: string;
  name: string;
  price: string;
  inStock: boolean | null;
  stockStatus: string;
  /** Product page; only http(s) URLs are passed on, so the console can link it safely. */
  url: string | null;
  /** When part-finder read price and stock from the store (ISO 8601). */
  fetchedAt: string | null;
  /** The store could not be reached, so price and stock are an older answer, as of `fetchedAt`. */
  stale: boolean;
}

export type PartLookupOutcome = 'found' | 'not_found' | 'unsupported';

export interface PartLookupResult {
  outcome: PartLookupOutcome;
  matches: PartMatch[];
}

export interface PartFinderConfig {
  baseUrl: string;
  apiKey?: string;
}

const LOOKUP_FAILED = 'part-finder lookup failed';

function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}


/**
 * Looks one barcode up. part-finder answers a miss with 404 and input no store handles with 400; both
 * are outcomes here, not errors. Its other failures (5xx, 401, bad JSON) become 502 and a timeout,
 * ours or the store's, 504, so the console can say "try again".
 */
export async function lookupPart(
  config: PartFinderConfig,
  query: string,
  options: { fetchImpl?: typeof fetch; requestId?: string } = {},
): Promise<PartLookupResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  // Same shape as errors.ts logError, so request_id ties the line to the request's access log.
  const logLookupFailure = (fields: Record<string, unknown>) =>
    console.error(JSON.stringify({ msg: 'part_finder_error', request_id: options.requestId ?? null, ...fields }));
  const url = `${config.baseUrl}/api/v1/lookup?q=${encodeURIComponent(query)}`;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (config.apiKey) headers['X-API-Key'] = config.apiKey;

  let res: Response;
  try {
    res = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(PART_FINDER_TIMEOUT_MS) });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      logLookupFailure({ reason: 'timeout' });
      throw upstreamTimeout('part-finder did not answer in time');
    }
    logLookupFailure({ reason: 'network', error: err instanceof Error ? err.message : String(err) });
    throw upstreamError(LOOKUP_FAILED);
  }
  if (!res.ok) {
    // Go by part-finder's own error code, so a 404 from a proxy in between is not taken for a miss.
    const body = errorResponse.safeParse(await res.json().catch(() => null));
    const code = body.success ? body.data.error.code : null;
    if (res.status === 404 && code === 'not_found') return { outcome: 'not_found', matches: [] };
    if (res.status === 400 && code === 'invalid_request') return { outcome: 'unsupported', matches: [] };
    // 401 means PART_FINDER_API_KEY is wrong or missing: an operator problem, surfaced the same way.
    logLookupFailure({ reason: 'status', status: res.status, code });
    if (res.status === 504 && code === 'upstream_timeout') throw upstreamTimeout('The store did not answer in time');
    throw upstreamError(LOOKUP_FAILED);
  }

  let parsed: z.infer<typeof lookupResponse>;
  try {
    parsed = lookupResponse.parse(await res.json());
  } catch {
    logLookupFailure({ reason: 'invalid_body' });
    throw upstreamError(LOOKUP_FAILED);
  }

  const matches: PartMatch[] = parsed.items
    .filter((item) => item.status === 'ok' && item.sku.trim().length > 0)
    .map((item) => ({
      sku: item.sku.trim(),
      name: item.name,
      price: item.price,
      inStock: item.inStock,
      stockStatus: item.stockStatus,
      url: safeHttpUrl(item.url),
      fetchedAt: item.fetchedAt,
      stale: item.stale,
    }));
  return { outcome: matches.length > 0 ? 'found' : 'not_found', matches };
}
