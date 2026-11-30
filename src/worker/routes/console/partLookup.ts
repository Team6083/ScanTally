import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, notConfigured } from '../../errors';
import { requireRole } from '../../roleGuard';
import { parsePartFinderUrl } from '../../../shared/env';
import { normalizeBarcode } from '../../../domain/normalization';
import { lookupPart } from '../../partFinder';

/** Looks a scanned barcode up on the configured part-finder server, to suggest a SKU for a mapping. */
export const partLookupRoutes = new Hono<AppBindings>().get('/', requireRole('member'), async (c) => {
  const baseUrl = parsePartFinderUrl(c.env.PART_FINDER_URL, !!c.env.PART_FINDER);
  if (!baseUrl) throw notConfigured('Part lookup is not configured');
  const normalized = normalizeBarcode(c.req.query('barcode') ?? '');
  if (!normalized.ok) throw badRequest('invalid_barcode', 'Barcode failed normalization');
  const result = await lookupPart({ baseUrl, apiKey: c.env.PART_FINDER_API_KEY || undefined }, normalized.norm, {
    requestId: c.get('requestId'),
    // Through the VPC binding when there is one; otherwise the global fetch.
    fetchImpl: c.env.PART_FINDER ? c.env.PART_FINDER.fetch.bind(c.env.PART_FINDER) : undefined,
  });
  return c.json(result);
});
