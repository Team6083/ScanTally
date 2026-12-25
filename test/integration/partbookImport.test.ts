import { SELF, env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { sessionFor, testDb, type TestSession } from './helpers';

const BASE = 'https://example.com/api/console';
const admin = () => sessionFor('admin-sub', 'Admin', [env.ADMIN_ROLES]);

const preview = (s: TestSession) => SELF.fetch(`${BASE}/skus/partbook`, { headers: { cookie: s.cookieHeader } });

const commit = (s: TestSession, query: string, csv: string) =>
  SELF.fetch(`${BASE}/skus/import?${query}`, {
    method: 'POST',
    headers: { cookie: `${s.cookieHeader}; st_csrf=${s.csrfToken}`, 'x-csrf-token': s.csrfToken, origin: env.PUBLIC_BASE_URL, 'content-type': 'text/csv' },
    body: csv,
  });

const allSkus = async () => (await testDb().selectFrom('sku_refs').select(['sku', 'name']).orderBy('sku').execute()).map((r) => [r.sku, r.name]);

describe('partbook SKU import', () => {
  beforeEach(async () => {
    await testDb().deleteFrom('sku_refs').execute();
    await testDb()
      .insertInto('sku_refs')
      .values([
        { sku: 'KEEP-1', name: 'Not in partbook', imported_at: '2026-01-01T00:00:00.000Z' },
        { sku: 'PB-1', name: 'Old name', imported_at: '2026-01-01T00:00:00.000Z' },
      ])
      .execute();
  });

  it('is for admins only', async () => {
    const member = await sessionFor('member-sub', 'Member', [env.ALLOWED_ROLES]);
    expect((await preview(member)).status).toBe(403);
  });

  it('advertises the feature on /me', async () => {
    const res = await SELF.fetch(`${BASE}/me`, { headers: { cookie: (await admin()).cookieHeader } });
    expect((await res.json<{ features: { partbookImport: boolean } }>()).features.partbookImport).toBe(true);
  });

  it('previews every page without changing anything, then commits the preview and removes nothing', async () => {
    const session = await admin();
    const res = await preview(session);
    expect(res.status).toBe(200);
    const body = await res.json<{ csv: string; withoutSku: number; diff: Array<{ status: string; sku: string }> }>();
    expect(body.withoutSku).toBe(1);
    expect(body.diff.map((r) => [r.status, r.sku])).toEqual([
      ['change', 'PB-1'],
      ['add', 'PB-2'],
    ]);
    expect(await allSkus()).toEqual([['KEEP-1', 'Not in partbook'], ['PB-1', 'Old name']]);

    expect((await commit(session, 'dryRun=false&mode=merge', body.csv)).status).toBe(200);
    expect(await allSkus()).toEqual([
      ['KEEP-1', 'Not in partbook'],
      ['PB-1', 'New part name'],
      ['PB-2', 'Gear, 20T "steel"'],
    ]);
  });

  it('refuses an unknown mode instead of replacing the list', async () => {
    expect((await commit(await admin(), 'dryRun=false&mode=mrege', 'sku,name\nA,B\n')).status).toBe(400);
    expect(await allSkus()).toHaveLength(2);
  });

  it('still replaces the list for a plain CSV import', async () => {
    expect((await commit(await admin(), 'dryRun=false', 'sku,name\nA,B\n')).status).toBe(200);
    expect(await allSkus()).toEqual([['A', 'B']]);
  });
});
