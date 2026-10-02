import { Hono } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, notFound } from '../../errors';
import { requireRole } from '../../roleGuard';
import {
  applyMappingCsvImport,
  conflictingMappings,
  createMapping,
  deleteMapping,
  getMappingById,
  getMappingByNorm,
  listMappings,
  updateMapping,
} from '../../../db/barcodeMappings';
import { getLocationPrefix } from '../../../db/settings';
import { diffMappingCsv, parseMappingCsv, toCsv, withBom } from '../../../domain/csv';
import { normalizeBarcode } from '../../../domain/normalization';
import { mappingCreateBody, mappingUpdateBody } from '../../../shared/schemas/console';

export const mappingsRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const db = c.get('db');
    const rows = await listMappings(db, c.req.query('search') || undefined);
    const conflicting = new Set((await conflictingMappings(db)).map((m) => m.id));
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
      })),
    });
  })
  .post('/', requireRole('admin'), async (c) => {
    const db = c.get('db');
    const body = mappingCreateBody.parse(await c.req.json());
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
    return c.json({ id }, 201);
  })
  .patch('/:id', requireRole('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getMappingById(db, c.req.param('id'));
    if (!existing) throw notFound('Mapping not found');
    const body = mappingUpdateBody.parse(await c.req.json());
    const session = c.get('session');
    if (!session) throw forbidden();
    await updateMapping(c.env.DB, db, existing.id, body, session.sub, new Date().toISOString());
    return c.json({ ok: true });
  })
  .delete('/:id', requireRole('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getMappingById(db, c.req.param('id'));
    if (!existing) throw notFound('Mapping not found');
    const session = c.get('session');
    if (!session) throw forbidden();
    await deleteMapping(c.env.DB, db, existing.id, session.sub, new Date().toISOString());
    return c.json({ ok: true });
  })
  .post('/import', requireRole('admin'), async (c) => {
    const db = c.get('db');
    const dryRun = c.req.query('dryRun') !== 'false';
    const text = await c.req.text();
    const parsed = parseMappingCsv(text);
    if (parsed.error) throw badRequest('invalid_csv', 'Missing required header row (barcode,sku[,note])');

    const [existing, locationPrefix] = await Promise.all([listMappings(db), getLocationPrefix(db)]);
    const existingRows = existing.map((m) => ({ barcodeNorm: m.barcode_norm, sku: m.sku, note: m.note }));
    const diff = diffMappingCsv(parsed.rows, existingRows, locationPrefix);

    if (dryRun) return c.json({ diff });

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
