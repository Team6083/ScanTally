import { Hono, type Context } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden } from '../../errors';
import { requireRole, requireRoleFresh } from '../../roleGuard';
import { applySkuCsvImport, listSkuRefs } from '../../../db/skuRefs';
import { diffSkuCsv, parseSkuCsv, toCsv, withBom } from '../../../domain/csv';

export const skusRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const rows = await listSkuRefs(c.get('db'));
    const needle = c.req.query('search')?.toLowerCase();
    const filtered = needle ? rows.filter((r) => r.sku.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle)) : rows;
    return c.json({ skus: filtered });
  })
  .post('/import', requireRoleFresh('admin', { skip: (c: Context<AppBindings>) => c.req.query('dryRun') !== 'false' }), async (c) => {
    const db = c.get('db');
    const dryRun = c.req.query('dryRun') !== 'false';
    const text = await c.req.text();
    const parsed = parseSkuCsv(text);
    if (parsed.error) throw badRequest('invalid_csv', 'Missing required header row (sku,name)');

    const existing = await listSkuRefs(db);
    const diff = diffSkuCsv(parsed.rows, existing);
    if (dryRun) return c.json({ diff });

    const session = c.get('session');
    if (!session) throw forbidden();
    await applySkuCsvImport(c.env.DB, db, diff, session.sub, new Date().toISOString());
    return c.json({ diff });
  })
  .get('/export.csv', requireRole('member'), async (c) => {
    const rows = await listSkuRefs(c.get('db'));
    const csv = withBom(toCsv([['sku', 'name'], ...rows.map((r) => [r.sku, r.name])]));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="skus.csv"');
    return c.body(csv);
  });
