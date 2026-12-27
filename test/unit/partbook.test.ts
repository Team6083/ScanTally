import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPartbookSkus } from '../../src/worker/partbook';
import { partbookConfig, type PartbookConfig } from '../../src/shared/env';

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

  it('reads the timeout strictly', () => {
    expect(partbookConfig(env)?.timeoutMs).toBe(5_000);
    expect(partbookConfig({ ...env, PARTBOOK_TIMEOUT: '500ms' })?.timeoutMs).toBe(500);
    expect(partbookConfig({ ...env, PARTBOOK_TIMEOUT: '1m' })?.timeoutMs).toBe(60_000);
    for (const bad of ['5', '0s', 'soon', '11m']) {
      expect(() => partbookConfig({ ...env, PARTBOOK_TIMEOUT: bad })).toThrow(/PARTBOOK_TIMEOUT/);
    }
  });

  it('names its own variable when the URL is not acceptable', () => {
    expect(() => partbookConfig({ ...env, PARTBOOK_BASE_URL: 'http://partbook.example.com' })).toThrow(/PARTBOOK_BASE_URL/);
  });
});

describe('fetchPartbookSkus', () => {
  // A client of its own per test: tokens are cached per client for the life of the module.
  let config: PartbookConfig;
  let clients = 0;
  let expiresIn = 300;
  const item = (sku: string | null, name: string) => ({ sku, part: { name, status: 'active' } });
  let logged: ReturnType<typeof vi.spyOn>;

  const emptyList = async () => Response.json({ items: [], nextCursor: null });
  const run = (impl: () => Promise<Response>) => fetchPartbookSkus(config, { fetchImpl: impl as unknown as typeof fetch });
  const tokenRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === 'https://idp.example.com/token');

  beforeEach(() => {
    config = partbookConfig({ ...env, OIDC_SERVICE_CLIENT_ID: `svc:${++clients}` })!;
    expiresIn = 300;
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The identity provider: discovery, then the token endpoint.
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) =>
      String(url).includes('.well-known')
        ? Response.json({ token_endpoint: 'https://idp.example.com/token' })
        : Response.json({ access_token: 'service-token', expires_in: expiresIn }),
    ));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('merges repeats of one SKU and name, but keeps different names apart', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ items: [item('A', 'One'), item(' A ', 'One'), item('A', 'Two')], nextCursor: null })) as unknown as typeof fetch;
    expect((await fetchPartbookSkus(config, { fetchImpl })).rows).toEqual([{ sku: 'A', name: 'One' }, { sku: 'A', name: 'Two' }]);
  });

  it.each([
    ['a refused token', async () => new Response(null, { status: 401 }), 503],
    ['an unexpected body', async () => Response.json({ hello: 1 }), 503],
    ['a list that never ends', async () => Response.json({ items: [], nextCursor: 'again' }), 503],
    ['a request partbook calls invalid', async () => new Response(null, { status: 400 }), 500],
    ['a timeout', async () => { throw new DOMException('slow', 'TimeoutError'); }, 504],
  ])('fails on %s without logging the token or secret', async (_name, impl, status) => {
    await expect(fetchPartbookSkus(config, { fetchImpl: impl as unknown as typeof fetch })).rejects.toMatchObject({ status });
    const lines = JSON.stringify(logged.mock.calls);
    expect(lines).toContain('partbook_error');
    expect(lines).not.toContain('service-token');
    expect(lines).not.toContain(env.OIDC_SERVICE_CLIENT_SECRET);
  });

  it('signs in with client_secret_basic, form-encoding both parts', async () => {
    await run(emptyList);
    const init = tokenRequests()[0]![1]!;
    const basic = atob(new Headers(init.headers).get('authorization')!.replace('Basic ', ''));
    expect(basic).toBe(`svc%3A${clients}:${encodeURIComponent(env.OIDC_SERVICE_CLIENT_SECRET)}`);
    expect(String(init.body)).toBe('grant_type=client_credentials');
  });

  it('reuses the token until 30 s before it expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await run(emptyList);
    vi.setSystemTime(Date.now() + 269_000);
    await run(emptyList);
    expect(tokenRequests()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1_000);
    await run(emptyList);
    expect(tokenRequests()).toHaveLength(2);
  });

  it('drops the token when partbook refuses it, without retrying', async () => {
    const refuse = vi.fn(async () => new Response(null, { status: 401 }));
    await expect(run(refuse)).rejects.toMatchObject({ status: 503, code: 'upstream_unavailable' });
    expect(refuse).toHaveBeenCalledTimes(1);
    await run(emptyList);
    expect(tokenRequests()).toHaveLength(2);
  });

  it('answers 503 when the identity provider refuses the credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 400 })));
    await expect(run(emptyList)).rejects.toMatchObject({ status: 503 });
  });
});
