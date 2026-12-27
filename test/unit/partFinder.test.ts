import { describe, expect, it, vi } from 'vitest';
import { lookupPart } from '../../src/worker/partFinder';
import { AppError } from '../../src/worker/errors';
import { parsePartFinderUrl } from '../../src/shared/env';

const config = { baseUrl: 'https://pf.example.com', apiKey: 'k' };

function fakeFetch(response: Response | Error) {
  return vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

/** A failed lookup as part-finder answers it. */
const apiError = (status: number, code: string) => Response.json({ error: { code, message: 'm', details: {} } }, { status });

describe('parsePartFinderUrl', () => {
  it('treats unset or blank as disabled', () => {
    expect(parsePartFinderUrl(undefined)).toBeNull();
    expect(parsePartFinderUrl('  ')).toBeNull();
  });

  it('accepts https and drops trailing slashes', () => {
    expect(parsePartFinderUrl('https://pf.example.com/base/')).toBe('https://pf.example.com/base');
  });

  it('allows plain http only on loopback', () => {
    expect(parsePartFinderUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(() => parsePartFinderUrl('http://pf.example.com')).toThrow(/https/);
  });

  it('allows plain http on any host when reached through a VPC binding', () => {
    expect(parsePartFinderUrl('http://part-finder.internal:8080', true)).toBe('http://part-finder.internal:8080');
    expect(() => parsePartFinderUrl('ftp://part-finder.internal', true)).toThrow();
  });

  it.each(['not a url', 'ftp://pf.example.com', 'https://pf.example.com/?a=1', 'https://u:p@pf.example.com'])('rejects %s', (v) => {
    expect(() => parsePartFinderUrl(v)).toThrow();
  });
});

describe('lookupPart', () => {
  it('calls the versioned endpoint with the encoded query and API key, without following redirects', async () => {
    const f = fakeFetch(Response.json({ items: [] }));
    await lookupPart(config, 'a b&c', { fetchImpl: f });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://pf.example.com/api/v1/lookup?q=a%20b%26c');
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe('k');
    expect(init.redirect).toBe('manual');
  });

  it('omits the API key header when none is configured', async () => {
    const f = fakeFetch(Response.json({ items: [] }));
    await lookupPart({ baseUrl: config.baseUrl }, 'x', { fetchImpl: f });
    const [, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty('X-API-Key');
  });

  it('keeps ok items with a SKU and ignores the rest', async () => {
    const f = fakeFetch(
      Response.json({
        items: [
          { query: 'x', status: 'ok', sku: ' REV-11-2159 ', name: 'Hub', price: '1', inStock: false, stockStatus: 'out_of_stock', url: 'https://rev.example/x', fetchedAt: '2026-12-20T01:02:03Z', stale: true, error: null },
          { query: 'x', status: 'ok', sku: '', name: 'No SKU' },
          { query: 'x', status: 'error', error: { code: 'not_found', message: 'not found' } },
        ],
      }),
    );
    const result = await lookupPart(config, 'x', { fetchImpl: f });
    expect(result).toEqual({
      outcome: 'found',
      matches: [{ sku: 'REV-11-2159', name: 'Hub', price: '1', inStock: false, stockStatus: 'out_of_stock', url: 'https://rev.example/x', fetchedAt: '2026-12-20T01:02:03Z', stale: true }],
    });
  });

  it.each([
    ['non-2xx status', new Response('nope', { status: 401 })],
    ['a redirect', new Response(null, { status: 302, headers: { location: 'https://elsewhere' } })],
    ['a body that is not JSON', new Response('<html>')],
    ['an unexpected shape', Response.json({ status: 'ok' })],
    ['the bare array of older part-finder versions', Response.json([{ status: 'ok', sku: 'X-1' }])],
    ['a store failure', apiError(503, 'upstream_unavailable')],
    ["a 404 that is not part-finder's own", new Response('<html>', { status: 404 })],
    ['a network failure', new TypeError('connection refused')],
  ])('maps %s to 502 upstream_error', async (_label, response) => {
    const err = await lookupPart(config, 'x', { fetchImpl: fakeFetch(response) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(502);
    expect((err as AppError).code).toBe('upstream_error');
  });

  it('reports a 404 as not_found, a 400 as unsupported and no usable item as not_found', async () => {
    const outcome = async (response: Response) => (await lookupPart(config, 'x', { fetchImpl: fakeFetch(response) })).outcome;
    expect(await outcome(apiError(404, 'not_found'))).toBe('not_found');
    expect(await outcome(apiError(400, 'invalid_request'))).toBe('unsupported');
    expect(await outcome(Response.json({ items: [] }))).toBe('not_found');
  });

  it('logs failures with the request id and never the API key', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await lookupPart(config, 'x', { fetchImpl: fakeFetch(new Response('', { status: 500 })), requestId: 'req-1' }).catch(() => {});
    const line = String(spy.mock.calls[0]?.[0]);
    spy.mockRestore();
    expect(JSON.parse(line)).toMatchObject({ msg: 'part_finder_error', request_id: 'req-1', status: 500 });
    expect(line).not.toContain(config.apiKey);
  });

  it.each([
    ['our own timeout', new DOMException('timed out', 'TimeoutError') as unknown as Error],
    ["part-finder's upstream_timeout", apiError(504, 'upstream_timeout')],
  ])('maps %s to 504', async (_label, response) => {
    const err = await lookupPart(config, 'x', { fetchImpl: fakeFetch(response) }).catch((e: unknown) => e);
    expect((err as AppError).status).toBe(504);
  });
});
