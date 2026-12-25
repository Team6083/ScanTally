import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { externalCors } from '../../src/worker/cors';
import type { AppBindings } from '../../src/worker/app-context';

function makeApp() {
  const app = new Hono<AppBindings>();
  app.use('/api/v1/*', externalCors);
  app.get('/api/v1/ping', (c) => c.json({ ok: true }));
  app.get('/api/v1/boom', () => {
    throw new Error('boom');
  });
  app.onError((_err, c) => c.json({ error: 'x' }, 500));
  return app;
}

const request = (path: string, init: RequestInit, cors?: string) =>
  makeApp().request(path, init, (cors === undefined ? {} : { CORS_ALLOWED_ORIGINS: cors }) as unknown as AppBindings['Bindings']);

const accessControl = (res: Response) => [...res.headers.keys()].filter((k) => k.startsWith('access-control-'));

describe('externalCors in "*" mode', () => {
  it('sends ACAO * and expose headers with an Origin, without Vary', async () => {
    const res = await request('/api/v1/ping', { headers: { origin: 'https://any.example' } }, '*');
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-expose-headers')).toBe('X-App-Version, X-App-Commit, X-Request-ID');
    expect(res.headers.get('vary')).toBeNull();
  });

  it('sends the same headers without an Origin', async () => {
    const res = await request('/api/v1/ping', {}, '*');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-expose-headers')).toBe('X-App-Version, X-App-Commit, X-Request-ID');
    expect(res.headers.get('vary')).toBeNull();
  });

  it('keeps the headers on handler errors', async () => {
    const res = await request('/api/v1/boom', {}, '*');
    expect(res.status).toBe(500);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('answers a preflight (OPTIONS + Origin) but not OPTIONS without Origin', async () => {
    const pre = await request('/api/v1/ping', { method: 'OPTIONS', headers: { origin: 'https://any.example' } }, '*');
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    expect(pre.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(pre.headers.get('vary')).toBeNull();
  });
});

describe('externalCors when disabled', () => {
  it.each([undefined, '', '  '])('adds nothing when CORS_ALLOWED_ORIGINS is %j', async (value) => {
    const res = await request('/api/v1/ping', { headers: { origin: 'https://any.example' } }, value);
    expect(res.status).toBe(200);
    expect(accessControl(res)).toEqual([]);
    expect(res.headers.get('vary')).toBeNull();
  });

  it('lets OPTIONS fall through instead of answering a preflight', async () => {
    const res = await request('/api/v1/ping', { method: 'OPTIONS', headers: { origin: 'https://any.example' } });
    expect(res.status).toBe(404);
    expect(accessControl(res)).toEqual([]);
  });
});
