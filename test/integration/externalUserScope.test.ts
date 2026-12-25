import { SELF, env } from 'cloudflare:test';
import { inject } from 'vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { importJWK, SignJWT } from 'jose';
import { seedJob, testDb } from './helpers';
import { roleClaims } from './roleClaims';
import type { GeneralAccess } from '../../src/domain/jobAccess';

async function mintToken(sub: string, roles: string[]) {
  const jwk = inject('mockOidcPrivateJwk');
  const key = await importJWK(jwk, 'RS256');
  return new SignJWT({ typ: 'Bearer', ...roleClaims(roles) })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
    .setIssuer(env.OIDC_ISSUER)
    .setAudience(env.OIDC_AUDIENCE)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

const MEMBER = (): string => env.ALLOWED_ROLES;
const ADMIN = () => env.ADMIN_ROLES;
const SERVICE = () => env.API_READ_ROLES;

async function get(path: string, token: string) {
  return SELF.fetch(`https://example.com/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });
}

async function listIds(token: string, query = ''): Promise<string[]> {
  const res = await get(`/jobs${query}`, token);
  expect(res.status).toBe(200);
  return (await res.json<{ jobs: Array<{ id: string }> }>()).jobs.map((j) => j.id);
}

async function seed(name: string, ownerSub: string, generalAccess: GeneralAccess) {
  return (await seedJob({ name, ownerSub, generalAccess })).job.id;
}

async function share(jobId: string, sub: string, level: 'viewer' | 'editor') {
  await testDb()
    .insertInto('job_shares')
    .values({ job_id: jobId, user_sub: sub, level, created_at: new Date().toISOString(), created_by_sub: 'someone' })
    .execute();
}

describe('external API with a person\'s own token', () => {
  const alice = 'alice-sub';

  async function scenario() {
    const tag = crypto.randomUUID().slice(0, 8);
    return {
      own: await seed(`own-${tag}`, alice, 'off'),
      shared: await (async () => {
        const id = await seed(`shared-${tag}`, `other-${tag}`, 'off');
        await share(id, alice, 'viewer');
        return id;
      })(),
      general: await seed(`general-${tag}`, `other-${tag}`, 'view'),
      generalEdit: await seed(`generalEdit-${tag}`, `other-${tag}`, 'edit'),
      hidden: await seed(`hidden-${tag}`, `other-${tag}`, 'off'),
      sharedWithOther: await (async () => {
        const id = await seed(`sharedWithOther-${tag}`, `other-${tag}`, 'off');
        await share(id, `someone-else-${tag}`, 'editor');
        return id;
      })(),
    };
  }

  it('lists only the jobs the person can see', async () => {
    const jobs = await scenario();
    const ids = await listIds(await mintToken(alice, [MEMBER()]));
    for (const id of [jobs.own, jobs.shared, jobs.general, jobs.generalEdit]) expect(ids).toContain(id);
    for (const id of [jobs.hidden, jobs.sharedWithOther]) expect(ids).not.toContain(id);
  });

  it('keeps the filters and cursor paging working', async () => {
    const jobs = await scenario();
    const token = await mintToken(alice, [MEMBER()]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(`/jobs?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, token);
      const body: { jobs: Array<{ id: string }>; nextCursor: string | null } = await res.json();
      seen.push(...body.jobs.map((j) => j.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toContain(jobs.own);
    expect(seen).not.toContain(jobs.hidden);
    expect(new Set(seen).size).toBe(seen.length);
    await testDb().updateTable('jobs').set({ status: 'closed' }).where('id', '=', jobs.own).execute();
    const closed = await listIds(token, '?status=closed');
    expect(closed).toContain(jobs.own);
    expect(closed).not.toContain(jobs.shared);
  });

  it('shows an admin every job', async () => {
    const jobs = await scenario();
    const ids = await listIds(await mintToken('admin-sub', [ADMIN()]));
    for (const id of Object.values(jobs)) expect(ids).toContain(id);
  });

  it('still shows a service caller every job', async () => {
    const jobs = await scenario();
    const ids = await listIds(await mintToken('svc-sub', [SERVICE()]));
    for (const id of Object.values(jobs)) expect(ids).toContain(id);
  });

  it('a service token that also holds the member role stays a service caller', async () => {
    const jobs = await scenario();
    const ids = await listIds(await mintToken(alice, [SERVICE(), MEMBER()]));
    expect(ids).toContain(jobs.hidden);
  });

  it('returns a job and its summary with viewer access or more, 404 otherwise', async () => {
    const jobs = await scenario();
    const token = await mintToken(alice, [MEMBER()]);
    for (const id of [jobs.own, jobs.shared, jobs.general, jobs.generalEdit]) {
      expect((await get(`/jobs/${id}`, token)).status).toBe(200);
      const summary = await get(`/jobs/${id}/summary`, token);
      expect(summary.status).toBe(200);
      expect(await summary.json()).toHaveProperty('lines');
    }
    for (const id of [jobs.hidden, jobs.sharedWithOther, 'no-such-job']) {
      for (const suffix of ['', '/summary']) {
        const res = await get(`/jobs/${id}${suffix}`, token);
        expect(res.status).toBe(404);
        const body = await res.json<{ error: { code: string; message: string } }>();
        expect(body.error).toMatchObject({ code: 'not_found', message: 'Job not found' });
      }
    }
  });

  it('lets an admin read any job', async () => {
    const jobs = await scenario();
    const token = await mintToken('admin-sub', [ADMIN()]);
    expect((await get(`/jobs/${jobs.hidden}`, token)).status).toBe(200);
    expect((await get(`/jobs/${jobs.hidden}/summary`, token)).status).toBe(200);
  });

  it('answers every other endpoint with 403 missing_role, while a service token still reads them', async () => {
    const jobs = await scenario();
    const user = await mintToken(alice, [MEMBER()]);
    const service = await mintToken('svc-sub', [SERVICE()]);
    const paths = [
      `/jobs/${jobs.own}/mappings`,
      `/jobs/${jobs.own}/events`,
      `/jobs/${jobs.hidden}/events`,
      '/conversion-rules',
      '/deletions',
      '/mappings',
      '/skus',
      '/changes',
      '/not-a-route',
    ];
    for (const path of paths) {
      const res = await get(path, user);
      expect(res.status, path).toBe(403);
      expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
    }
    for (const path of paths.filter((p) => p !== '/not-a-route')) expect((await get(path, service)).status, path).toBe(200);
  });

  it('refuses a token with neither role', async () => {
    const res = await get('/jobs', await mintToken(alice, ['some-other-role']));
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
  });

  describe('with ALLOWED_ROLES unset', () => {
    const original: string = env.ALLOWED_ROLES;
    afterEach(() => {
      (env as { ALLOWED_ROLES: string }).ALLOWED_ROLES = original;
    });

    it('does not turn a token without API_READ_ROLES into a member', async () => {
      await scenario();
      (env as { ALLOWED_ROLES: string }).ALLOWED_ROLES = '';
      for (const roles of [['some-other-role'], [original]]) {
        const res = await get('/jobs', await mintToken(alice, roles));
        expect(res.status).toBe(403);
        expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
      }
    });

    it('still serves admins as user callers and service tokens in full', async () => {
      const jobs = await scenario();
      (env as { ALLOWED_ROLES: string }).ALLOWED_ROLES = '';
      expect(await listIds(await mintToken('admin-sub', [ADMIN()]))).toContain(jobs.hidden);
      expect(await listIds(await mintToken('svc-sub', [SERVICE()]))).toContain(jobs.hidden);
    });
  });
});
