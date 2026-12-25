import { Hono, type Context } from 'hono';
import type { AppBindings } from './app-context';
import { createDb } from '../db/client';
import { assertEnv, type Env } from '../shared/env';
import { deleteUnrefreshableSessions } from '../db/sessions';
import { handleError } from './errors';
import { requestObservability } from './logging';
import { securityHeaders, scannerRouteHeaders, consoleRouteHeaders } from './security-headers';
import { scanRateLimit } from './rate-limit';
import { authRoutes } from './routes/auth';
import { scannerRoutes } from './routes/scanner';
import { consoleRoutes } from './routes/console';
import { externalCors } from './cors';
import { externalRoutes } from './routes/external';

const app = new Hono<AppBindings>();

app.use('*', requestObservability);
app.use('*', securityHeaders);
app.use('*', async (c, next) => {
  assertEnv(c.env);
  c.set('db', createDb(c.env.DB));
  await next();
});

app.use('/api/scan/*', scannerRouteHeaders);
app.use('/api/scan/*', scanRateLimit);

// Opt-in CORS for the external API only; registered before the route so preflights need no token.
app.use('/api/v1/*', externalCors);

app.route('/auth', authRoutes);
app.route('/api/scan', scannerRoutes);
app.route('/api/console', consoleRoutes);
app.route('/api/v1', externalRoutes);

// The scanner page itself: same HTML for any token (the token is only validated client-side via
// /api/scan/session). run_worker_first in wrangler.toml routes /s/* here so these headers apply;
// the bundled JS/CSS under /assets/scanner/* bypass the Worker and are served directly from edge.
app.get('/s/:token', scannerRouteHeaders, (c) => c.env.ASSETS.fetch(new URL('/s/index.html', c.req.url)));

// Admin console SPA: real built files (JS/CSS) under /app/assets/* are served as-is; any other
// /app or /app/* path (client-side routes like /app/jobs/123) falls back to the SPA shell.
const serveConsoleShell = async (c: Context<AppBindings>) => {
  const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
  if (assetResponse.status !== 404) return assetResponse;
  return c.env.ASSETS.fetch(new URL('/app/index.html', c.req.url));
};
app.get('/', (c) => c.redirect('/app'));
app.get('/app', consoleRouteHeaders, serveConsoleShell);
app.get('/app/*', consoleRouteHeaders, serveConsoleShell);

app.onError((err, c) => handleError(err, c));

export default {
  fetch: app.fetch,
  // Hourly Cron Trigger: drop sessions that can no longer be refreshed. Sessions that can still
  // refresh are never expired here; the IdP's SSO session settings are the only lifetime limit.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(deleteUnrefreshableSessions(createDb(env.DB), new Date()));
  },
} satisfies ExportedHandler<Env>;
