import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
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
async function login(sub: string, claims: Parameters<typeof controlIdp>[1] = {}) {
  const idpKey = crypto.randomUUID();
  await controlIdp({ idpKey }, { roles: [env.ROLE_MEMBER], ...claims });

  const start = await SELF.fetch('https://example.com/auth/login', { redirect: 'manual' });
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');

  const callback = await SELF.fetch(
    `https://example.com/auth/callback?code=${encodeURIComponent(`code|${sub}|${env.ROLE_MEMBER}|${idpKey}`)}&state=${state}`,
    { redirect: 'manual', headers: { cookie: cookiesFrom(start) } },
  );
  expect(callback.status).toBe(302);
  const cookie = cookiesFrom(callback);
  const row = await testDb().selectFrom('sessions').selectAll().where('sub', '=', sub).executeTakeFirstOrThrow();
  return { cookie, row };
}

async function me(cookie: string) {
  const res = await SELF.fetch('https://example.com/api/console/me', { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.json<Record<string, unknown>>();
}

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
