import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { requireRole } from '../../roleGuard';
import { getLocationPrefix, LOCATION_PREFIX_KEY, setSetting } from '../../../db/settings';
import { listMappings } from '../../../db/barcodeMappings';
import { settingsBody } from '../../../shared/schemas/console';

export const settingsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('admin'), async (c) => {
    return c.json({ locationPrefix: await getLocationPrefix(c.get('db')) });
  })
  .put('/', requireRole('admin'), async (c) => {
    const db = c.get('db');
    const body = settingsBody.parse(await c.req.json());
    await setSetting(db, LOCATION_PREFIX_KEY, body.locationPrefix);

    const affected =
      body.locationPrefix.length > 0
        ? (await listMappings(db)).filter((m) => m.barcode_norm.startsWith(body.locationPrefix))
        : [];

    return c.json({
      locationPrefix: body.locationPrefix,
      mappingsUsingPrefix: affected.map((m) => ({ id: m.id, barcodeNorm: m.barcode_norm, sku: m.sku })),
    });
  });
