import { Hono } from 'hono';
import type { JWTPayload } from 'jose';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppBindings } from '../app-context';
import {
  buildAuthorizationUrl,
  buildEndSessionUrl,
  completeLogin,
  generatePkce,
  getDiscovery,
  randomState,
} from '../../auth/oidcConsole';
import { bytesToBase64Url } from '../../auth/base64';
import { decryptJwe, encryptJwe } from '../../auth/sessionJwe';
import { CSRF_COOKIE, SESSION_COOKIE } from '../consoleAuth';
import { badRequest } from '../errors';

const OAUTH_STATE_COOKIE = 'st_oauth';
const SESSION_LIFETIME = '8h';

interface OAuthStateClaims extends JWTPayload {
  state: string;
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
    const redirectUri = redirectUriFor(c.env);

    const oauthJwe = await encryptJwe(
      { state, codeVerifier: pkce.verifier, redirectUri } satisfies OAuthStateClaims,
      c.env.SESSION_SECRET,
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
      codeChallenge: pkce.challenge,
    });
    return c.redirect(url);
  })
  .get('/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) throw badRequest('invalid_callback', 'Missing code or state');

    const oauthCookie = getCookie(c, OAUTH_STATE_COOKIE);
    if (!oauthCookie) throw badRequest('invalid_callback', 'Missing OAuth state cookie');
    deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });

    const saved = await decryptJwe<OAuthStateClaims>(oauthCookie, c.env.SESSION_SECRET).catch(() => {
      throw badRequest('invalid_callback', 'OAuth state cookie invalid or expired');
    });
    if (saved.state !== state) throw badRequest('invalid_callback', 'State mismatch');

    const identity = await completeLogin(c.env, {
      code,
      redirectUri: saved.redirectUri,
      codeVerifier: saved.codeVerifier,
    });

    const csrfToken = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)));
    const sessionJwe = await encryptJwe(
      { sub: identity.sub, name: identity.name, roles: identity.roles, csrf: csrfToken },
      c.env.SESSION_SECRET,
      SESSION_LIFETIME,
    );
    setCookie(c, SESSION_COOKIE, sessionJwe, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 8 * 60 * 60,
    });
    setCookie(c, CSRF_COOKIE, csrfToken, {
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 8 * 60 * 60,
    });

    return c.redirect(new URL('/app', c.env.PUBLIC_BASE_URL).toString());
  })
  .post('/logout', async (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, CSRF_COOKIE, { path: '/' });
    const discovery = await getDiscovery(c.env.OIDC_ISSUER);
    const endSessionUrl = buildEndSessionUrl(discovery, c.env.PUBLIC_BASE_URL);
    return c.json({ redirectTo: endSessionUrl ?? c.env.PUBLIC_BASE_URL });
  });
