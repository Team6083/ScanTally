import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { handleError } from '../../src/worker/errors';
import { seedJob, sessionFor } from './helpers';

/** The JSON lines the Worker wrote with console.log during the callback, parsed. */
async function captureLogs(run: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await run();
    return spy.mock.calls.flatMap((args) => {
      try {
        return [JSON.parse(String(args[0])) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  } finally {
    spy.mockRestore();
  }
}

// Injected through the miniflare bindings in vitest.config.ts; the generated Env type only knows wrangler.toml vars.
const build = env as unknown as { APP_VERSION: string; APP_COMMIT: string };

const accessLogs = (logs: Array<Record<string, unknown>>) => logs.filter((l) => l.msg === 'http_request');

afterEach(() => vi.restoreAllMocks());

describe('response headers', () => {
  it('carries X-App-Version and X-App-Commit on success, auth failure, not found and asset responses', async () => {
    const urls = [
      'https://example.com/api/v1/jobs', // 401
      'https://example.com/api/console/me', // 401
      'https://example.com/api/nope', // 404
      'https://example.com/auth/login', // redirect
    ];
    for (const url of urls) {
      const res = await SELF.fetch(url, { redirect: 'manual' });
      expect(res.headers.get('x-app-version'), url).toBe(build.APP_VERSION);
      expect(res.headers.get('x-app-commit'), url).toBe(build.APP_COMMIT);
      expect(res.headers.get('x-request-id'), url).toBeTruthy();
    }
    const ok = await SELF.fetch('https://example.com/api/console/me', {
      headers: { cookie: (await sessionFor('obs-sub', 'Obs', [env.ALLOWED_ROLES])).cookieHeader },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-app-version')).toBe(build.APP_VERSION);
  });

  it('falls back to "unknown" when the deploy did not inject a version or commit', async () => {
    // Calls the Worker directly with an env that lacks both variables.
    const worker = (await import('../../src/worker/index')).default;
    const res = await worker.fetch(new Request('https://example.com/api/nope'), { ...env, APP_VERSION: undefined, APP_COMMIT: undefined } as unknown as typeof env, {
      waitUntil() {},
      passThroughOnException() {},
      props: {},
    } as unknown as ExecutionContext);
    expect(res.headers.get('x-app-version')).toBe('unknown');
    expect(res.headers.get('x-app-commit')).toBe('unknown');
  });
});

describe('X-Request-ID', () => {
  it('echoes a request ID sent by the caller and logs it', async () => {
    const logs = await captureLogs(async () => {
      const res = await SELF.fetch('https://example.com/api/console/me', { headers: { 'x-request-id': 'req-from-caller.1' } });
      expect(res.headers.get('x-request-id')).toBe('req-from-caller.1');
    });
    expect(accessLogs(logs).map((l) => l.request_id)).toContain('req-from-caller.1');
  });

  it('generates one when absent and replaces an unsafe one', async () => {
    const a = await SELF.fetch('https://example.com/api/console/me');
    const b = await SELF.fetch('https://example.com/api/console/me', { headers: { 'x-request-id': 'bad id\twith spaces' } });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(a.headers.get('x-request-id')).toMatch(uuid);
    expect(b.headers.get('x-request-id')).toMatch(uuid);
    expect(a.headers.get('x-request-id')).not.toBe(b.headers.get('x-request-id'));
  });
});

describe('http_request access log', () => {
  it('writes one line with method, route pattern, status, integer duration_ms and request_id', async () => {
    const { job } = await seedJob();
    const session = await sessionFor('log-sub', 'Log', [env.ALLOWED_ROLES]);
    const logs = await captureLogs(async () => {
      await SELF.fetch(`https://example.com/api/console/jobs/${job.id}?secret=1`, {
        headers: { cookie: session.cookieHeader, 'x-request-id': 'log-1' },
      });
    });
    const lines = accessLogs(logs);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toMatchObject({ msg: 'http_request', method: 'GET', status: 200, request_id: 'log-1' });
    expect(line.route).toBe('/api/console/jobs/:id');
    expect(Number.isInteger(line.duration_ms)).toBe(true);
    // Neither the job ID nor the query string may leak into the log.
    const raw = JSON.stringify(line);
    expect(raw).not.toContain(job.id);
    expect(raw).not.toContain('secret');
  });

  it('does not log a scanner join token and reports the pattern of the scanner routes', async () => {
    const { token } = await seedJob();
    const logs = await captureLogs(async () => {
      await SELF.fetch(`https://example.com/api/scan/state?token=${token}&deviceId=d1`);
    });
    const raw = JSON.stringify(logs);
    expect(raw).not.toContain(token);
    expect(accessLogs(logs)[0]).toMatchObject({ method: 'GET', route: '/api/scan/state' });
  });

  it('reports "unmatched" instead of the raw path when no route matches', async () => {
    const logs = await captureLogs(async () => {
      await SELF.fetch('https://example.com/no/such/path/12345');
    });
    const line = accessLogs(logs)[0]!;
    expect(line.status).toBe(404);
    expect(line.route).toBe('unmatched');
  });

  it('logs a failing request too', async () => {
    const logs = await captureLogs(async () => {
      await SELF.fetch('https://example.com/api/v1/jobs', { headers: { 'x-request-id': 'fail-1' } });
    });
    expect(accessLogs(logs)[0]).toMatchObject({ status: 401, route: '/api/v1/jobs', request_id: 'fail-1' });
  });
});

describe('malformed JSON', () => {
  it('answers 400 invalid_request when the request body is not JSON', async () => {
    const res = await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    const body = await res.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('invalid_request');
  });

  it('keeps a SyntaxError from server-side parsing a 500, not a client error', async () => {
    const app = new Hono();
    app.onError(handleError);
    app.get('/boom', () => JSON.parse('{broken'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await app.request('/boom');
    spy.mockRestore();
    expect(res.status).toBe(500);
    const body = await res.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('internal_error');
  });
});
