import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { requireRole, requireRoleFresh } from '../../roleGuard';
import { getLocationPrefix, LOCATION_PREFIX_KEY, setSetting } from '../../../db/settings';
import { listMappings } from '../../../db/barcodeMappings';
import { jobMappingsUsingPrefix } from '../../../db/jobBarcodeMappings';
import { settingsBody } from '../../../shared/schemas/console';
import { readJson } from '../../errors';

export const settingsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('admin'), async (c) => {
    return c.json({ locationPrefix: await getLocationPrefix(c.get('db')) });
  })
  .put('/', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const body = settingsBody.parse(await readJson(c));
    await setSetting(db, LOCATION_PREFIX_KEY, body.locationPrefix);

    const affected =
      body.locationPrefix.length > 0
        ? (await listMappings(db)).filter((m) => m.barcode_norm.startsWith(body.locationPrefix))
        : [];

    const jobAffected = await jobMappingsUsingPrefix(db, body.locationPrefix);

    // Nothing is deleted automatically; the admin decides what to do with each clashing mapping.
    return c.json({
      locationPrefix: body.locationPrefix,
      mappingsUsingPrefix: affected.map((m) => ({ id: m.id, barcodeNorm: m.barcode_norm, sku: m.sku })),
      jobMappingsUsingPrefix: jobAffected.map((m) => ({ id: m.id, jobId: m.job_id, barcodeNorm: m.barcode_norm, sku: m.sku })),
    });
  });
