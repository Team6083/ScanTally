import { Hono } from 'hono';
import type { JWTPayload } from 'jose';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppBindings } from '../app-context';
import {
  MissingRefreshTokenError,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  completeLogin,
  generatePkce,
  getDiscovery,
  randomNonce,
  randomState,
  revokeRefreshToken,
} from '../../auth/oidcConsole';
import { bytesToBase64Url } from '../../auth/base64';
import { decryptJwe, encryptJwe } from '../../auth/sessionJwe';
import { createSessionCookie, readSessionCookie } from '../../auth/sessionCookie';
import { decryptToken, encryptToken } from '../../auth/scannerToken';
import { upsertUser } from '../../db/users';
import { deleteSession, getSession, insertSession } from '../../db/sessions';
import { CSRF_COOKIE, SESSION_COOKIE, clearSessionCookies } from '../consoleAuth';
import { assertLogoutCsrf } from '../csrf';
import { AppError, badRequest } from '../errors';

const OAUTH_STATE_COOKIE = 'st_oauth';
/**
 * Sessions have no fixed lifetime (refresh decides), so the cookies are persistent with the
 * longest lifetime browsers honor rather than a deliberate limit.
 */
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;

interface OAuthStateClaims extends JWTPayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
}

function redirectUriFor(env: { PUBLIC_BASE_URL: string }): string {
  return new URL('/auth/callback', env.PUBLIC_BASE_URL).toString();
}

export const authRoutes = new Hono<AppBindings>()
  .get('/login', async (c) => {
    const discovery = await getDiscovery(c.env.OIDC_ISSUER);
    const pkce = await generatePkce();
    const state = randomState();
    const nonce = randomNonce();
    const redirectUri = redirectUriFor(c.env);

    const oauthJwe = await encryptJwe(
      { state, nonce, codeVerifier: pkce.verifier, redirectUri } satisfies OAuthStateClaims,
      c.env.OAUTH_STATE_KEY,
      '10m',
    );
    setCookie(c, OAUTH_STATE_COOKIE, oauthJwe, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 600,
    });

    const url = buildAuthorizationUrl({
      discovery,
      clientId: c.env.OIDC_CLIENT_ID,
      redirectUri,
      state,
      nonce,
      codeChallenge: pkce.challenge,
    });
    return c.redirect(url);
  })
  .get('/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) throw badRequest('invalid_request', 'Missing code or state');

    const oauthCookie = getCookie(c, OAUTH_STATE_COOKIE);
    if (!oauthCookie) throw badRequest('invalid_request', 'Missing OAuth state cookie');
    deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });

    const saved = await decryptJwe<OAuthStateClaims>(oauthCookie, c.env.OAUTH_STATE_KEY).catch(() => {
      throw badRequest('invalid_request', 'OAuth state cookie invalid or expired');
    });
    if (saved.state !== state) throw badRequest('invalid_request', 'State mismatch');
    if (typeof saved.nonce !== 'string' || !saved.nonce) {
      throw badRequest('invalid_request', 'OAuth state cookie invalid or expired');
    }

    const { identity, tokens } = await completeLogin(c.env, {
      code,
      redirectUri: saved.redirectUri,
      codeVerifier: saved.codeVerifier,
      nonce: saved.nonce,
    }).catch((err: unknown) => {
      if (err instanceof MissingRefreshTokenError) {
        console.error(JSON.stringify({ msg: 'config_error', request_id: c.get('requestId'), reason: err.message }));
        throw new AppError(500, 'config_error', 'Server is misconfigured');
      }
      throw err;
    });

    const csrfToken = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)));
    const { cookieValue, sessionId } = await createSessionCookie(c.env.SESSION_SIGNING_KEY);
    const now = new Date().toISOString();
    await insertSession(c.get('db'), {
      id: sessionId,
      sub: identity.sub,
      name: identity.name,
      photo_url: identity.photoUrl ?? null,
      roles: JSON.stringify(identity.roles),
      refresh_token_enc: await encryptToken(tokens.refreshToken, c.env.TOKEN_ENC_KEY),
      access_token_enc: await encryptToken(tokens.accessToken, c.env.TOKEN_ENC_KEY),
      access_expires_at: tokens.accessExpiresAt,
      csrf_token: csrfToken,
      created_at: now,
      last_seen_at: now,
      refresh_expires_at: tokens.refreshExpiresAt,
      refresh_lock_until: null,
    });
    await upsertUser(c.get('db'), { sub: identity.sub, name: identity.name, photoUrl: identity.photoUrl ?? null, now });

    setCookie(c, SESSION_COOKIE, cookieValue, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE,
    });
    setCookie(c, CSRF_COOKIE, csrfToken, {
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE,
    });

    return c.redirect(new URL('/app', c.env.PUBLIC_BASE_URL).toString());
  })
  .post('/logout', async (c) => {
    // Once CSRF passes, works even when the access token is stale or the IdP is down: it never fails.
    // Without a session row there is no server-side state to protect (and no token to revoke), so
    // that branch only clears the cookies and never contacts the IdP.
    const cookie = getCookie(c, SESSION_COOKIE);
    const sessionId = cookie ? await readSessionCookie(cookie, c.env.SESSION_SIGNING_KEY) : null;
    const row = sessionId ? await getSession(c.get('db'), sessionId) : undefined;
    if (!row) {
      clearSessionCookies(c);
      return c.json({ redirectTo: c.env.PUBLIC_BASE_URL });
    }
    assertLogoutCsrf(c, row.csrf_token);
    await deleteSession(c.get('db'), row.id);
    const refreshToken = await decryptToken(row.refresh_token_enc, c.env.TOKEN_ENC_KEY).catch(() => null);
    if (refreshToken) await revokeRefreshToken(c.env, refreshToken);
    clearSessionCookies(c);

    const discovery = await getDiscovery(c.env.OIDC_ISSUER).catch(() => null);
    const endSessionUrl = discovery ? buildEndSessionUrl(discovery, c.env.OIDC_CLIENT_ID, c.env.PUBLIC_BASE_URL) : null;
    return c.json({ redirectTo: endSessionUrl ?? c.env.PUBLIC_BASE_URL });
  });
