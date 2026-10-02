import { SELF, env } from 'cloudflare:test';
import { inject } from 'vitest';
import { describe, expect, it } from 'vitest';
import { importJWK, SignJWT } from 'jose';
import { seedJob } from './helpers';

async function mintToken(roles: string[]) {
  const jwk = inject('mockOidcPrivateJwk');
  const key = await importJWK(jwk, 'RS256');
  return new SignJWT({ resource_access: { [env.OIDC_CLIENT_ID]: { roles } } })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
    .setIssuer(env.OIDC_ISSUER)
    .setAudience(env.API_AUDIENCE)
    .setSubject('external-system')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

describe('external API v1', () => {
  it('rejects requests without a bearer token', async () => {
    const res = await SELF.fetch('https://example.com/api/v1/jobs');
    expect(res.status).toBe(401);
  });

  it('rejects a validly-signed token missing the API role', async () => {
    const token = await mintToken(['some-other-role']);
    const res = await SELF.fetch('https://example.com/api/v1/jobs', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it('accepts a token with the API role and lists jobs', async () => {
    await seedJob({ name: 'Visible to external API' });
    const token = await mintToken([env.ROLE_API_READ]);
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
    const token = await new SignJWT2({ resource_access: { [env.OIDC_CLIENT_ID]: { roles: [env.ROLE_API_READ] } } })
      .setProtectedHeader({ alg: 'RS256', kid: 'not-the-real-key' })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.API_AUDIENCE)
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

    const token = await mintToken([env.ROLE_API_READ]);
    const res = await SELF.fetch('https://example.com/api/v1/deletions', {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json<{ deletions: Array<{ jobId: string }> }>();
    expect(body.deletions.some((d) => d.jobId === job.id)).toBe(true);
  });
});
