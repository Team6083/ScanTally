import { Hono, type Context } from 'hono';
import type { AppBindings } from '../../app-context';
import { badRequest, forbidden, notConfigured } from '../../errors';
import { requireRole, requireRoleFresh } from '../../roleGuard';
import { applySkuCsvImport, listSkuRefs } from '../../../db/skuRefs';
import { diffSkuCsv, parseSkuCsv, toCsv, withBom, type SkuImportMode } from '../../../domain/csv';
import { partbookConfig } from '../../../shared/env';
import { fetchPartbookSkus } from '../../partbook';

/** Refuses a misspelled mode: falling back to 'replace' would delete SKUs the caller meant to keep. */
function parseImportMode(value: string | undefined): SkuImportMode {
  if (value === undefined || value === 'replace') return 'replace';
  if (value === 'merge') return 'merge';
  throw badRequest('invalid_request', 'mode must be "replace" or "merge"');
}

export const skusRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const rows = await listSkuRefs(c.get('db'));
    const needle = c.req.query('search')?.toLowerCase();
    const filtered = needle ? rows.filter((r) => r.sku.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle)) : rows;
    return c.json({ skus: filtered });
  })
  /**
   * What partbook would add or rename. Changes nothing: the console sends the returned `csv` to
   * /import?mode=merge, so what gets committed is what was previewed even if partbook changes meanwhile.
   */
  .get('/partbook', requireRole('admin'), async (c) => {
    const config = partbookConfig(c.env);
    if (!config) throw notConfigured('The partbook import is not configured');
    const { rows, withoutSku } = await fetchPartbookSkus(config, {
      requestId: c.get('requestId'),
      fetchImpl: c.env.PARTBOOK ? c.env.PARTBOOK.fetch.bind(c.env.PARTBOOK) : undefined,
    });
    const csv = toCsv([['sku', 'name'], ...rows.map((r) => [r.sku, r.name])]);
    const diff = diffSkuCsv(parseSkuCsv(csv).rows, await listSkuRefs(c.get('db')), 'merge');
    return c.json({ csv, diff, withoutSku });
  })
  .post('/import', requireRoleFresh('admin', { skip: (c: Context<AppBindings>) => c.req.query('dryRun') !== 'false' }), async (c) => {
    const db = c.get('db');
    const dryRun = c.req.query('dryRun') !== 'false';
    const mode = parseImportMode(c.req.query('mode'));
    const text = await c.req.text();
    const parsed = parseSkuCsv(text);
    if (parsed.error) throw badRequest('invalid_csv', 'Missing required header row (sku,name)');

    const existing = await listSkuRefs(db);
    const diff = diffSkuCsv(parsed.rows, existing, mode);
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
