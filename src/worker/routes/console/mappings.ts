import { Hono, type Context } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, notFound, readJson } from '../../errors';
import { requireRole, requireRoleFresh } from '../../roleGuard';
import {
  applyMappingCsvImport,
  conflictingMappings,
  countOverridingJobs,
  createMapping,
  deleteMapping,
  getMappingById,
  getMappingByNorm,
  listMappings,
  updateMapping,
} from '../../../db/barcodeMappings';
import { getLocationPrefix } from '../../../db/settings';
import { convertedBarcodeHints } from '../../../db/conversionPreview';
import { diffMappingCsv, parseMappingCsv, toCsv, withBom } from '../../../domain/csv';
import { normalizeBarcode } from '../../../domain/normalization';
import { mappingCreateBody, mappingUpdateBody } from '../../../shared/schemas/console';

/** A CSV preview writes nothing, so it does not need the IdP round trip that the commit does. */
const isDryRun = (c: Context<AppBindings>) => c.req.query('dryRun') !== 'false';

export const mappingsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const db = c.get('db');
    const rows = await listMappings(db, c.req.query('search') || undefined);
    const [conflictingRows, overriding] = await Promise.all([conflictingMappings(db), countOverridingJobs(db)]);
    const conflicting = new Set(conflictingRows.map((m) => m.id));
    return c.json({
      mappings: rows.map((m) => ({
        id: m.id,
        barcodeNorm: m.barcode_norm,
        barcodeEan: m.barcode_ean,
        sku: m.sku,
        note: m.note,
        createdBySub: m.created_by_sub,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
        conflict: conflicting.has(m.id),
        // Unfinished jobs that carry their own mapping for this barcode.
        overriddenByJobs: overriding.get(m.id) ?? 0,
      })),
    });
  })
  .post('/', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const body = mappingCreateBody.parse(await readJson(c));
    const normalized = normalizeBarcode(body.barcode);
    if (!normalized.ok) throw badRequest('invalid_barcode', 'Barcode failed normalization');
    const locationPrefix = await getLocationPrefix(db);
    if (locationPrefix.length > 0 && normalized.norm.startsWith(locationPrefix)) {
      throw badRequest('location_prefix', 'Barcode uses the reserved location prefix');
    }
    if (await getMappingByNorm(db, normalized.norm)) {
      throw badRequest('duplicate_mapping', 'A mapping for this barcode already exists');
    }

    const session = c.get('session');
    if (!session) throw forbidden();
    const id = await createMapping(c.env.DB, db, {
      barcodeNorm: normalized.norm,
      sku: body.sku,
      note: body.note ?? null,
      createdBySub: session.sub,
      now: new Date().toISOString(),
    });
    const hints = await convertedBarcodeHints(db, false, [normalized.norm]);
    return c.json({ id, convertedBarcode: hints.get(normalized.norm) ?? null }, 201);
  })
  .patch('/:id', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getMappingById(db, c.req.param('id'));
    if (!existing) throw notFound('Mapping not found');
    const body = mappingUpdateBody.parse(await readJson(c));
    const session = c.get('session');
    if (!session) throw forbidden();
    await updateMapping(c.env.DB, db, existing.id, body, session.sub, new Date().toISOString());
    const hints = await convertedBarcodeHints(db, false, [existing.barcode_norm]);
    return c.json({ ok: true, convertedBarcode: hints.get(existing.barcode_norm) ?? null });
  })
  .delete('/:id', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getMappingById(db, c.req.param('id'));
    if (!existing) throw notFound('Mapping not found');
    const session = c.get('session');
    if (!session) throw forbidden();
    await deleteMapping(c.env.DB, db, existing.id, session.sub, new Date().toISOString());
    return c.json({ ok: true });
  })
  .post('/import', requireRoleFresh('admin', { skip: isDryRun }), async (c) => {
    const db = c.get('db');
    const dryRun = c.req.query('dryRun') !== 'false';
    const text = await c.req.text();
    const parsed = parseMappingCsv(text);
    if (parsed.error) throw badRequest('invalid_csv', 'Missing required header row (barcode,sku[,note])');

    const [existing, locationPrefix] = await Promise.all([listMappings(db), getLocationPrefix(db)]);
    const existingRows = existing.map((m) => ({ barcodeNorm: m.barcode_norm, sku: m.sku, note: m.note }));
    const diff = diffMappingCsv(parsed.rows, existingRows, locationPrefix);

    if (dryRun) {
      const hints = await convertedBarcodeHints(db, false, diff.flatMap((r) => ('barcodeNorm' in r ? [r.barcodeNorm] : [])));
      return c.json({ diff: diff.map((r) => ('barcodeNorm' in r ? { ...r, convertedBarcode: hints.get(r.barcodeNorm) ?? null } : r)) });
    }

    const existingIdByNorm = new Map(existing.map((m) => [m.barcode_norm, m.id]));
    const session = c.get('session');
    if (!session) throw forbidden();
    await applyMappingCsvImport(c.env.DB, db, diff, existingIdByNorm, session.sub, new Date().toISOString());
    return c.json({ diff });
  })
  .get('/export.csv', requireRole('member'), async (c) => {
    const rows = await listMappings(c.get('db'));
    const csv = withBom(
      toCsv([['barcode', 'sku', 'note'], ...rows.map((m) => [m.barcode_norm, m.sku, m.note ?? ''])]),
    );
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="mappings.csv"');
    return c.body(csv);
  });
