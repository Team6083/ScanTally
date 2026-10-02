import { Hono } from 'hono';
import type { AppBindings } from './app-context';
import { createDb } from '../db/client';
import { assertEnv } from '../shared/env';
import { handleError } from './errors';
import { requestLogging } from './logging';
import { securityHeaders, scannerRouteHeaders } from './security-headers';
import { scanRateLimit } from './rate-limit';
import { authRoutes } from './routes/auth';
import { scannerRoutes } from './routes/scanner';
import { consoleRoutes } from './routes/console';
import { externalRoutes } from './routes/external';

const app = new Hono<AppBindings>();

app.use('*', securityHeaders);
app.use('*', async (c, next) => {
  assertEnv(c.env);
  c.set('db', createDb(c.env.DB));
  await next();
});
app.use('*', requestLogging);

app.use('/api/scan/*', scannerRouteHeaders);
app.use('/api/scan/*', scanRateLimit);

app.route('/auth', authRoutes);
app.route('/api/scan', scannerRoutes);
app.route('/api/console', consoleRoutes);
app.route('/api/v1', externalRoutes);

// The scanner page itself: same HTML for any token (the token is only validated client-side via
// /api/scan/session). run_worker_first in wrangler.toml routes /s/* here so these headers apply;
// the bundled JS/CSS under /assets/scanner/* bypass the Worker and are served directly from edge.
app.get('/s/:token', scannerRouteHeaders, (c) => c.env.ASSETS.fetch(new URL('/s/index.html', c.req.url)));

app.onError((err, c) => handleError(err, c));

export default app;
