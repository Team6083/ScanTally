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

/** What one item of part-finder's GET /api/v1/lookup response may contain; unknown fields are ignored. */
const lookupItem = z.object({
  status: z.string(),
  name: z.string().optional().default(''),
  sku: z.string().optional().default(''),
  price: z.string().optional().default(''),
  in_stock: z.boolean().nullable().optional().default(null),
  stock_status: z.string().optional().default(''),
  url: z.string().optional().default(''),
  error: z.string().optional().default(''),
});
const lookupResponse = z.array(lookupItem);

export interface PartMatch {
  sku: string;
  name: string;
  price: string;
  inStock: boolean | null;
  stockStatus: string;
  /** Product page; only http(s) URLs are passed on, so the console can link it safely. */
  url: string | null;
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
 * Looks one barcode up. A miss is an empty result, not an error; part-finder's own failures
 * ("upstream error", 5xx, bad JSON) become 502 and a timeout 504, so the console can say "try again".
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
    // 401 means PART_FINDER_API_KEY is wrong or missing: an operator problem, surfaced the same way.
    logLookupFailure({ reason: 'status', status: res.status });
    throw upstreamError(LOOKUP_FAILED);
  }

  let parsed: z.infer<typeof lookupResponse>;
  try {
    parsed = lookupResponse.parse(await res.json());
  } catch {
    logLookupFailure({ reason: 'invalid_body' });
    throw upstreamError(LOOKUP_FAILED);
  }

  const matches: PartMatch[] = parsed
    .filter((item) => item.status === 'ok' && item.sku.trim().length > 0)
    .map((item) => ({
      sku: item.sku.trim(),
      name: item.name,
      price: item.price,
      inStock: item.in_stock,
      stockStatus: item.stock_status,
      url: safeHttpUrl(item.url),
    }));
  if (matches.length > 0) return { outcome: 'found', matches };

  const errors = parsed.filter((item) => item.status !== 'ok').map((item) => item.error);
  if (errors.includes('upstream error')) {
    logLookupFailure({ reason: 'upstream_error' });
    throw upstreamError(LOOKUP_FAILED);
  }
  if (errors.length > 0 && errors.every((e) => e === 'unsupported input')) return { outcome: 'unsupported', matches: [] };
  return { outcome: 'not_found', matches: [] };
}
