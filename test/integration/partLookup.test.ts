import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { sessionFor } from './helpers';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);

async function lookup(barcode: string, cookieHeader?: string) {
  return SELF.fetch(`https://example.com/api/console/part-lookup?barcode=${encodeURIComponent(barcode)}`, {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  });
}

describe('console part lookup', () => {
  it('requires a session', async () => {
    expect((await lookup('722787604379')).status).toBe(401);
  });

  it('advertises the feature on /me when PART_FINDER_URL is set', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/me', { headers: { cookie: session.cookieHeader } });
    expect((await res.json<{ features: { partLookup: boolean } }>()).features.partLookup).toBe(true);
  });

  it('returns matches, sending the API key and dropping non-http product links', async () => {
    const session = await member();
    const res = await lookup(' 722787604379​', session.cookieHeader);
    expect(res.status).toBe(200);
    const body = await res.json<{ outcome: string; matches: Array<{ sku: string; name: string; inStock: boolean | null; url: string | null }> }>();
    expect(body.outcome).toBe('found');
    expect(body.matches).toEqual([
      { sku: '1310-0016-0008', name: 'Hyper Hub', price: '6.99', inStock: true, stockStatus: 'in_stock', url: 'https://www.gobilda.com/hyper-hub/', fetchedAt: '2026-12-27T08:00:00Z', stale: false },
      { sku: 'X-1', name: 'Bad link', price: '', inStock: null, stockStatus: 'unknown', url: null, fetchedAt: '2026-12-27T08:00:00Z', stale: true },
    ]);
  });

  it('reports a miss and an unsupported input as outcomes, not errors', async () => {
    const session = await member();
    expect(await (await lookup('012345678905', session.cookieHeader)).json()).toEqual({ outcome: 'not_found', matches: [] });
    expect(await (await lookup('hello', session.cookieHeader)).json()).toEqual({ outcome: 'unsupported', matches: [] });
  });

  it("turns part-finder's 503 into 502 upstream_error", async () => {
    const session = await member();
    const res = await lookup('500000000000', session.cookieHeader);
    expect(res.status).toBe(502);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('upstream_error');
  });

  it('rejects an empty barcode', async () => {
    const session = await member();
    const res = await lookup('   ', session.cookieHeader);
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('invalid_barcode');
  });
});
