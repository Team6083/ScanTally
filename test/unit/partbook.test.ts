import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPartbookSkus } from '../../src/worker/partbook';
import { partbookConfig } from '../../src/shared/env';

const env = {
  PARTBOOK_BASE_URL: 'https://partbook.example.com/',
  OIDC_ISSUER: 'https://idp.example.com/realms/x',
  OIDC_SERVICE_CLIENT_ID: 'svc',
  OIDC_SERVICE_CLIENT_SECRET: btoa('fake-secret'),
};

describe('partbookConfig', () => {
  it('is off until the URL and both service account settings are present', () => {
    expect(partbookConfig(env)?.baseUrl).toBe('https://partbook.example.com');
    for (const key of ['PARTBOOK_BASE_URL', 'OIDC_SERVICE_CLIENT_ID', 'OIDC_SERVICE_CLIENT_SECRET'] as const) {
      expect(partbookConfig({ ...env, [key]: undefined })).toBeNull();
    }
  });

  it('names its own variable when the URL is not acceptable', () => {
    expect(() => partbookConfig({ ...env, PARTBOOK_BASE_URL: 'http://partbook.example.com' })).toThrow(/PARTBOOK_BASE_URL/);
  });
});

describe('fetchPartbookSkus', () => {
  const config = partbookConfig(env)!;
  const item = (sku: string | null, name: string) => ({ sku, part: { name, status: 'active' } });
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The identity provider: discovery, then the token endpoint.
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) =>
      String(url).includes('.well-known')
        ? Response.json({ token_endpoint: 'https://idp.example.com/token' })
        : Response.json({ access_token: 'service-token' }),
    ));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('merges repeats of one SKU and name, but keeps different names apart', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ items: [item('A', 'One'), item(' A ', 'One'), item('A', 'Two')], nextCursor: null })) as unknown as typeof fetch;
    expect((await fetchPartbookSkus(config, { fetchImpl })).rows).toEqual([{ sku: 'A', name: 'One' }, { sku: 'A', name: 'Two' }]);
  });

  it.each([
    ['a refused token', async () => new Response(null, { status: 401 }), 502],
    ['an unexpected body', async () => Response.json({ hello: 1 }), 502],
    ['a list that never ends', async () => Response.json({ items: [], nextCursor: 'again' }), 502],
    ['a timeout', async () => { throw new DOMException('slow', 'TimeoutError'); }, 504],
  ])('fails on %s without logging the token or secret', async (_name, impl, status) => {
    await expect(fetchPartbookSkus(config, { fetchImpl: impl as unknown as typeof fetch })).rejects.toMatchObject({ status });
    const lines = JSON.stringify(logged.mock.calls);
    expect(lines).toContain('partbook_error');
    expect(lines).not.toContain('service-token');
    expect(lines).not.toContain(env.OIDC_SERVICE_CLIENT_SECRET);
  });
});
