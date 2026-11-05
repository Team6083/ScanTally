import { SELF, env } from 'cloudflare:test';
import { inject } from 'vitest';
import { describe, expect, it } from 'vitest';
import { importJWK, SignJWT } from 'jose';
import { seedJob, testDb } from './helpers';
import { roleClaims } from './roleClaims';

async function mintToken(roles: string[]) {
  const jwk = inject('mockOidcPrivateJwk');
  const key = await importJWK(jwk, 'RS256');
  return new SignJWT({ typ: 'Bearer', ...roleClaims(roles) })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
    .setIssuer(env.OIDC_ISSUER)
    .setAudience(env.OIDC_AUDIENCE)
    .setSubject('external-system')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

describe('external API v1', () => {
  it('rejects requests without a bearer token', async () => {
    const res = await SELF.fetch('https://example.com/api/v1/jobs');
    expect(res.status).toBe(401);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('unauthenticated');
  });

  it('rejects a validly-signed token missing the API role', async () => {
    const token = await mintToken(['some-other-role']);
    const res = await SELF.fetch('https://example.com/api/v1/jobs', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
  });

  it('takes camelCase query parameters and ignores the old snake_case names', async () => {
    const old = await seedJob({ name: 'Old job' });
    const db = testDb();
    await db.updateTable('jobs').set({ updated_at: '2020-01-01T00:00:00.000Z', archived: 1 }).where('id', '=', old.job.id).execute();
    await seedJob({ name: 'Fresh job' });
    const token = await mintToken([env.API_READ_ROLES]);
    const list = async (query: string) => {
      const res = await SELF.fetch(`https://example.com/api/v1/jobs?${query}`, { headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
      return (await res.json<{ jobs: Array<{ id: string }> }>()).jobs.map((j) => j.id);
    };
    expect(await list('includeArchived=true')).toContain(old.job.id);
    expect(await list('includeArchived=false')).not.toContain(old.job.id);
    expect(await list('include_archived=true')).not.toContain(old.job.id);
    expect(await list('includeArchived=true&updatedSince=2021-01-01T00:00:00Z')).not.toContain(old.job.id);
    expect(await list('includeArchived=true&updated_since=2021-01-01T00:00:00Z')).toContain(old.job.id);
  });

  it('answers a bad query value with invalid_request and details.fields', async () => {
    const token = await mintToken([env.API_READ_ROLES]);
    const res = await SELF.fetch('https://example.com/api/v1/jobs?status=bogus', { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(400);
    const body = await res.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>();
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.details.fields.map((f) => f.field)).toContain('status');
  });

  it('accepts a token with the API role and lists jobs', async () => {
    await seedJob({ name: 'Visible to external API' });
    const token = await mintToken([env.API_READ_ROLES]);
    const res = await SELF.fetch('https://example.com/api/v1/jobs', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json<{ jobs: Array<{ name: string }> }>();
    expect(body.jobs.some((j) => j.name === 'Visible to external API')).toBe(true);
  });

  it('rejects a token signed with an unknown key', async () => {
    const { generateKeyPair, SignJWT: SignJWT2 } = await import('jose');
    const { privateKey } = await generateKeyPair('RS256');
    const token = await new SignJWT2({ ...roleClaims([env.API_READ_ROLES]) })
      .setProtectedHeader({ alg: 'RS256', kid: 'not-the-real-key' })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('attacker')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    const res = await SELF.fetch('https://example.com/api/v1/jobs', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });

  it('returns a tombstone via /deletions after a job is deleted directly', async () => {
    const { job } = await seedJob({ name: 'To be deleted' });
    const { testDb } = await import('./helpers');
    const { deleteJobCascade } = await import('../../src/db/jobs');
    const db = testDb();
    await deleteJobCascade(env.DB, db, job, 'admin-sub', new Date().toISOString());

    const token = await mintToken([env.API_READ_ROLES]);
    const res = await SELF.fetch('https://example.com/api/v1/deletions', {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json<{ deletions: Array<{ jobId: string }> }>();
    expect(body.deletions.some((d) => d.jobId === job.id)).toBe(true);
  });
});

describe('external API v1 token hardening', () => {
  const base = () => ({ typ: 'Bearer', ...roleClaims([env.API_READ_ROLES]) });
  const call = (token: string) =>
    SELF.fetch('https://example.com/api/v1/jobs', { headers: { authorization: `Bearer ${token}` } });

  async function mint(claims: Record<string, unknown>, mutate: (jwt: SignJWT) => SignJWT = (j) => j) {
    const jwk = inject('mockOidcPrivateJwk');
    const key = await importJWK(jwk, 'RS256');
    const jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('external-system')
      .setIssuedAt()
      .setExpirationTime('5m');
    return mutate(jwt).sign(key);
  }

  it('rejects an HS256 token signed with an arbitrary secret', async () => {
    const token = await new SignJWT(base())
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('attacker')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('0123456789abcdef0123456789abcdef'));
    expect((await call(token)).status).toBe(401);
  });

  it('rejects an unsigned (alg none) token', async () => {
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
    const token = `${b64({ alg: 'none' })}.${b64({
      ...base(),
      iss: env.OIDC_ISSUER,
      aud: env.OIDC_AUDIENCE,
      sub: 'attacker',
      exp: Math.floor(Date.now() / 1000) + 300,
    })}.`;
    expect((await call(token)).status).toBe(401);
  });

  it('accepts only typ exactly Bearer (rejects ID, Refresh, other case, and a missing typ)', async () => {
    expect((await call(await mint({ ...base(), typ: 'ID' }))).status).toBe(401);
    expect((await call(await mint({ ...base(), typ: 'Refresh' }))).status).toBe(401);
    expect((await call(await mint({ ...base(), typ: 'bearer' }))).status).toBe(401);
    expect((await call(await mint(roleClaims([env.API_READ_ROLES])))).status).toBe(401);
    expect((await call(await mint({ ...base(), typ: 'Bearer' }))).status).toBe(200);
  });

  it('rejects a wrong audience, wrong issuer, expired token, and a missing subject', async () => {
    expect((await call(await mint(base(), (j) => j.setAudience('someone-else')))).status).toBe(401);
    expect((await call(await mint(base(), (j) => j.setIssuer('https://evil.example.com')))).status).toBe(401);
    expect((await call(await mint(base(), (j) => j.setExpirationTime(Math.floor(Date.now() / 1000) - 3600)))).status).toBe(401);
    const jwk = inject('mockOidcPrivateJwk');
    const noSub = await new SignJWT(base())
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setExpirationTime('5m')
      .sign(await importJWK(jwk, 'RS256'));
    expect((await call(noSub)).status).toBe(401);
  });

  it('rejects a token that is not yet valid (nbf in the future)', async () => {
    expect((await call(await mint(base(), (j) => j.setNotBefore(Math.floor(Date.now() / 1000) + 3600)))).status).toBe(401);
  });
});
