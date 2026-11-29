import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { AppError, badRequest } from '../../errors';
import { requireRole } from '../../roleGuard';
import { parsePartFinderUrl } from '../../../shared/env';
import { normalizeBarcode } from '../../../domain/normalization';
import { lookupPart } from '../../partFinder';

/** Looks a scanned barcode up on the configured part-finder server, to suggest a SKU for a mapping. */
export const partLookupRoutes = new Hono<AppBindings>().get('/', requireRole('member'), async (c) => {
  const baseUrl = parsePartFinderUrl(c.env.PART_FINDER_URL);
  if (!baseUrl) throw new AppError(404, 'not_configured', 'Part lookup is not configured');
  const normalized = normalizeBarcode(c.req.query('barcode') ?? '');
  if (!normalized.ok) throw badRequest('invalid_barcode', 'Barcode failed normalization');
  const result = await lookupPart({ baseUrl, apiKey: c.env.PART_FINDER_API_KEY || undefined }, normalized.norm);
  return c.json(result);
});
