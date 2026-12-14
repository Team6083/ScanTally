import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { requireConsoleSession } from '../../consoleAuth';
import { csrfCheck } from '../../csrf';
import { jobsRoutes } from './jobs';
import { usersRoutes } from './users';
import { mappingsRoutes } from './mappings';
import { skusRoutes } from './skus';
import { settingsRoutes } from './settings';
import { meRoutes } from './me';
import { partLookupRoutes } from './partLookup';
import { conversionRulesRoutes } from './conversionRules';

export const consoleRoutes = new Hono<AppBindings>()
  .use('*', requireConsoleSession)
  .use('*', csrfCheck)
  .route('/jobs', jobsRoutes)
  .route('/mappings', mappingsRoutes)
  .route('/conversion-rules', conversionRulesRoutes)
  .route('/skus', skusRoutes)
  .route('/settings', settingsRoutes)
  .route('/me', meRoutes)
  .route('/users', usersRoutes)
  .route('/part-lookup', partLookupRoutes);
