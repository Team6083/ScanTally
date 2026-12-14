import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { encryptJwe } from '../../src/auth/sessionJwe';
import { controlIdp, testDb } from './helpers';

const PHOTO = 'https://idp.example.com/avatars/me.png';
const OTHER_PHOTO = 'https://idp.example.com/avatars/other.png';

/** Joins the name=value part of every Set-Cookie header into a Cookie header. */
function cookiesFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((c) => !c.endsWith('='))
    .join('; ');
}

/**
 * Drives /auth/login -> mock IdP code -> /auth/callback and returns the resulting session cookies.
 * The mock IdP's authorization code carries the sub, roles and the key its claims are stored under.
 */
async function attemptLogin(sub: string, claims: Parameters<typeof controlIdp>[1] = {}, nonceOverride?: string) {
  const idpKey = crypto.randomUUID();
  await controlIdp({ idpKey }, { roles: [env.ALLOWED_ROLES], ...claims });

  const start = await SELF.fetch('https://example.com/auth/login', { redirect: 'manual' });
  expect(start.status).toBe(302);
  const authUrl = new URL(start.headers.get('location') ?? '');
  const state = authUrl.searchParams.get('state');
  const nonce = nonceOverride ?? authUrl.searchParams.get('nonce');

  const callback = await SELF.fetch(
    `https://example.com/auth/callback?code=${encodeURIComponent(`code|${sub}|${env.ALLOWED_ROLES}|${idpKey}|${nonce}`)}&state=${state}`,
    { redirect: 'manual', headers: { cookie: cookiesFrom(start) } },
  );
  if (callback.status !== 302) return { status: callback.status, cookie: '', row: undefined };
  const cookie = cookiesFrom(callback);
  const row = await testDb().selectFrom('sessions').selectAll().where('sub', '=', sub).executeTakeFirst();
  return { status: 302, cookie, row };
}

async function login(sub: string, claims: Parameters<typeof controlIdp>[1] = {}) {
  const result = await attemptLogin(sub, claims);
  expect(result.status).toBe(302);
  if (!result.row) throw new Error('login created no session');
  return { cookie: result.cookie, row: result.row };
}

async function me(cookie: string) {
  const res = await SELF.fetch('https://example.com/api/console/me', { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.json<Record<string, unknown>>();
}

describe('login user directory', () => {
  it('upserts the user on every login so they can be found by name', async () => {
    await login('dir-sub', { name: 'First Name', picture: PHOTO });
    const first = await testDb().selectFrom('users').selectAll().where('sub', '=', 'dir-sub').executeTakeFirst();
    expect(first).toMatchObject({ name: 'First Name', photo_url: PHOTO });

    await login('dir-sub', { name: 'Second Name', picture: null });
    const rows = await testDb().selectFrom('users').selectAll().where('sub', '=', 'dir-sub').execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Second Name', photo_url: null });
  });
});

describe('login profile photo', () => {
  it('stores the picture claim from the ID token and serves it on /me', async () => {
    const { cookie, row } = await login('pic-sub', { name: 'Pic', picture: PHOTO });
    expect(row.name).toBe('Pic');
    expect(row.photo_url).toBe(PHOTO);
    expect(await me(cookie)).toMatchObject({ name: 'Pic', photoUrl: PHOTO });
  });

  it('falls back to avatar_url when there is no picture claim', async () => {
    const { row } = await login('avatar-sub', { name: 'Avatar', avatarUrl: OTHER_PHOTO });
    expect(row.photo_url).toBe(OTHER_PHOTO);
  });

  it('prefers picture over avatar_url', async () => {
    const { row } = await login('both-sub', { name: 'Both', picture: PHOTO, avatarUrl: OTHER_PHOTO });
    expect(row.photo_url).toBe(PHOTO);
  });

  it('stores NULL and omits photoUrl on /me when the IdP sends no photo', async () => {
    const { cookie, row } = await login('nopic-sub', { name: 'NoPic' });
    expect(row.photo_url).toBeNull();
    expect(await me(cookie)).not.toHaveProperty('photoUrl');
  });

  it('stores NULL when the picture claim is an empty string', async () => {
    const { row } = await login('emptypic-sub', { name: 'EmptyPic', picture: '' });
    expect(row.photo_url).toBeNull();
  });
});

// The callback answers every token failure with the same 401 "unauthenticated", so these tests cannot
// tell which check fired; test/unit/oidcTokens.test.ts asserts each check individually.
describe('login token validation', () => {
  async function sessionCount(sub: string) {
    const rows = await testDb().selectFrom('sessions').select('id').where('sub', '=', sub).execute();
    return rows.length;
  }

  it('sends a nonce in the authorization request', async () => {
    const start = await SELF.fetch('https://example.com/auth/login', { redirect: 'manual' });
    expect(new URL(start.headers.get('location') ?? '').searchParams.get('nonce')).toBeTruthy();
  });

  it('refuses the login when the ID token nonce does not match', async () => {
    const result = await attemptLogin('nonce-sub', {}, 'attacker-nonce');
    expect(result.status).toBe(401);
    expect(await sessionCount('nonce-sub')).toBe(0);
  });

  it('refuses the login when the ID token has no nonce claim', async () => {
    const result = await attemptLogin('nonce-missing-sub', {}, '');
    expect(result.status).toBe(401);
    expect(await sessionCount('nonce-missing-sub')).toBe(0);
  });

  it('refuses the callback when the saved OAuth state has no nonce (cookie from before nonces)', async () => {
    const idpKey = crypto.randomUUID();
    await controlIdp({ idpKey }, { roles: [env.ALLOWED_ROLES] });
    const cookie = await encryptJwe(
      { state: 's1', codeVerifier: 'v', redirectUri: 'https://example.com/auth/callback' },
      env.OAUTH_STATE_KEY,
      '10m',
    );
    const res = await SELF.fetch(
      `https://example.com/auth/callback?code=${encodeURIComponent(`code|old-sub|${env.ALLOWED_ROLES}|${idpKey}|n`)}&state=s1`,
      { redirect: 'manual', headers: { cookie: `st_oauth=${cookie}` } },
    );
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('invalid_request');
    expect(await sessionCount('old-sub')).toBe(0);
  });

  it('refuses the login when the ID token audience is not our client', async () => {
    const result = await attemptLogin('aud-sub', { idClaims: { aud: 'some-other-client', azp: 'some-other-client' } });
    expect(result.status).toBe(401);
    expect(await sessionCount('aud-sub')).toBe(0);
  });

  it('refuses the login when the ID token azp is not our client (multiple audiences)', async () => {
    const result = await attemptLogin('azp-sub', { idClaims: { aud: [env.OIDC_CLIENT_ID, 'other'], azp: 'other' } });
    expect(result.status).toBe(401);
  });

  it('refuses the login when the access token azp is not our client', async () => {
    const result = await attemptLogin('acc-azp-sub', { accessClaims: { azp: 'some-other-client' } });
    expect(result.status).toBe(401);
  });

  it('refuses the login when the access token sub differs from the ID token sub', async () => {
    const result = await attemptLogin('sub-mismatch', { idClaims: { sub: 'someone-else' } });
    expect(result.status).toBe(401);
    expect(await sessionCount('sub-mismatch')).toBe(0);
  });
});
