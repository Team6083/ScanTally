import { SELF, env } from 'cloudflare:test';
import { importJWK, SignJWT } from 'jose';
import { beforeEach, describe, expect, inject, it } from 'vitest';
import { roleClaims } from './roleClaims';
import { seedJob, sessionFor, testDb, type TestSession } from './helpers';
import { insertConversionRuleQuery, touchOpenJobsBatchQueries, type NewConversionRule } from '../../src/db/conversionRules';
import { runBatch } from '../../src/db/batch';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);
const admin = () => sessionFor('admin-sub', 'Admin Person', [env.ADMIN_ROLES]);
const json = { 'content-type': 'application/json' };

function call(session: TestSession, method: string, path: string, body?: unknown) {
  return SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, ...json },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const post = (path: string, body: unknown) =>
  SELF.fetch(`https://example.com/api/scan/${path}`, { method: 'POST', headers: json, body: JSON.stringify(body) });

interface Resolution {
  sku: string | null;
  unknownReason: string | null;
  source: string | null;
  convertedCode: string;
  ruleId: string | null;
  multiplier: number;
  warnings: string[];
}
interface Result {
  id: string;
  result: string;
  resolution: Resolution | null;
  effectiveQuantity: number | null;
  skuTotal: number | null;
  alreadyScanned?: boolean;
}

async function join(token: string, deviceId = 'dev-1') {
  await post('session', { token, deviceId, scannerName: 'Alice' });
}

async function scan(token: string, barcode: string, quantity?: number, deviceId = 'dev-1'): Promise<Result> {
  const res = await post('events', {
    token,
    deviceId,
    events: [{ id: crypto.randomUUID(), kind: 'scan', barcode, quantity, clientScannedAt: new Date().toISOString() }],
  });
  expect(res.status).toBe(200);
  return (await res.json<{ results: Result[] }>()).results[0] as Result;
}

interface SummaryBarcode {
  barcode: string;
  source: string | null;
  ruleId: string | null;
  convertedCode: string;
  multiplier: number;
  effectiveQuantity: number | null;
  warnings: string[];
}
interface Line {
  lineKey: string;
  lineType: string;
  sku: string | null;
  quantity: number;
  unknownReason: string | null;
  barcodes: SummaryBarcode[];
}

async function summary(session: TestSession, jobId: string) {
  const res = await call(session, 'GET', `/api/console/jobs/${jobId}/summary`);
  expect(res.status).toBe(200);
  return res.json<{ frozen: boolean; lines: Line[] }>();
}

let seq = 0;
async function addRule(over: Partial<NewConversionRule> & Pick<NewConversionRule, 'pattern' | 'codeTemplate'>) {
  seq += 1;
  const id = over.id ?? `rule-${seq}`;
  await runBatch(env.DB, [
    insertConversionRuleQuery(testDb(), { id, position: seq, name: `Rule ${seq}`, actor: 'test', now: new Date().toISOString(), ...over }),
  ]);
  return id;
}

async function addGlobal(barcode: string, sku: string) {
  const res = await call(await admin(), 'POST', '/api/console/mappings', { barcode, sku });
  expect(res.status).toBe(201);
}

const AM = { pattern: '^am-?(\\d+)(?:#QTY(\\d+))?$', caseInsensitive: true, codeTemplate: 'AM$1', qtyTemplate: '$2' };

beforeEach(async () => {
  await testDb().deleteFrom('conversion_rules').execute();
});

describe('conversion rules in the live summary', () => {
  it('groups every spelling into one SKU, and multiplies (Qty mode: 3 x 5 = 15)', async () => {
    await addRule({ id: 'am', ...AM });
    await addGlobal('AM1234', 'SKU-AM');
    const { job, token } = await seedJob();
    await join(token);
    for (const code of ['am-1234', 'AM1234', 'AM-1234']) await scan(token, code);
    expect((await summary(await member(), job.id)).lines).toMatchObject([{ sku: 'SKU-AM', quantity: 3 }]);

    await scan(token, 'AM-1234#QTY5');
    await scan(token, 'AM-1234#QTY5', 3);
    const { lines } = await summary(await member(), job.id);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.quantity).toBe(3 + 5 + 15);
    expect(lines[0]?.barcodes).toEqual([
      { barcode: 'AM-1234', source: 'global_mapping', ruleId: 'am', convertedCode: 'AM1234', multiplier: 1, effectiveQuantity: 1, warnings: [] },
      { barcode: 'AM-1234#QTY5', source: 'global_mapping', ruleId: 'am', convertedCode: 'AM1234', multiplier: 5, effectiveQuantity: 20, warnings: [] },
      { barcode: 'AM1234', source: 'global_mapping', ruleId: 'am', convertedCode: 'AM1234', multiplier: 1, effectiveQuantity: 1, warnings: [] },
      { barcode: 'am-1234', source: 'global_mapping', ruleId: 'am', convertedCode: 'AM1234', multiplier: 1, effectiveQuantity: 1, warnings: [] },
    ]);
  });

  it('groups differently-cased scans into one SKU line with an upper rule', async () => {
    await addRule({ pattern: '^([a-z]+)-(\\d+)$', caseInsensitive: true, codeTemplate: '$1$2', outputCase: 'upper' });
    await testDb().insertInto('sku_refs').values({ sku: 'AB12', name: 'Ref', imported_at: new Date().toISOString() }).execute();
    const { job, token } = await seedJob();
    await join(token);
    for (const code of ['ab-12', 'AB-12', 'Ab-12']) await scan(token, code);
    try {
      const { lines } = await summary(await member(), job.id);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ sku: 'AB12', quantity: 3 });
      expect(lines[0]?.barcodes.map((b) => b.convertedCode)).toEqual(['AB12', 'AB12', 'AB12']);
    } finally {
      // beforeEach does not reset sku_refs, so this row must not leak into later tests.
      await testDb().deleteFrom('sku_refs').where('sku', '=', 'AB12').execute();
    }
  });

  it('counts an invalid multiplier as 1 and flags it', async () => {
    await addRule(AM);
    const { job, token } = await seedJob();
    await join(token);
    const r = await scan(token, 'AM-77#QTY0');
    expect(r).toMatchObject({ effectiveQuantity: 1, resolution: { multiplier: 1, warnings: ['invalid_multiplier'] } });
    const line = (await summary(await member(), job.id)).lines[0];
    expect(line?.barcodes[0]?.warnings).toEqual(['invalid_multiplier']);
  });

  it('skips disabled rules and lets the first match by position win', async () => {
    await addRule({ pattern: '^zz(\\d+)$', codeTemplate: 'OFF$1', enabled: false, position: 1 });
    await addRule({ pattern: '^zz(\\d+)$', codeTemplate: 'SECOND$1', position: 3 });
    const first = await addRule({ pattern: '^zz(\\d+)$', codeTemplate: 'FIRST$1', position: 2 });
    const { token } = await seedJob();
    await join(token);
    const r = await scan(token, 'zz5');
    expect(r.resolution).toMatchObject({ convertedCode: 'FIRST5', ruleId: first });
  });

  it('does not convert a barcode that starts with the location prefix', async () => {
    await addRule({ pattern: '^(.*)$', codeTemplate: 'X$1' });
    const { job, token } = await seedJob();
    await join(token);
    const r = await scan(token, 'LOC-A1');
    expect(r.resolution).toMatchObject({ convertedCode: 'LOC-A1', ruleId: null });
    expect((await summary(await member(), job.id)).lines[0]?.lineKey).toBe('unknown:LOC-A1');
  });

  it('applies the correction multiplier too', async () => {
    await addRule({ id: 'am', ...AM });
    const { job, token } = await seedJob();
    await join(token);
    await scan(token, 'AM-5#QTY4');
    await call(await member(), 'POST', `/api/console/jobs/${job.id}/close`);
    const correction = await call(await admin(), 'POST', `/api/console/jobs/${job.id}/corrections`, { kind: 'correction', barcode: 'AM-5#QTY4', quantity: -1, reason: 'miscount' });
    expect(correction.status).toBe(200);
    expect((await summary(await member(), job.id)).lines[0]?.quantity).toBe(0);
  });

  it('turns an empty converted code into an unknown conversion_empty line, which can be frozen', async () => {
    await addRule({ pattern: '^x(\\d+)?$', codeTemplate: '$1' });
    const { job, token } = await seedJob();
    await join(token);
    const r = await scan(token, 'x');
    expect(r.resolution).toMatchObject({ sku: null, unknownReason: 'conversion_empty', convertedCode: '' });
    expect((await summary(await member(), job.id)).lines).toMatchObject([{ lineType: 'unknown', unknownReason: 'conversion_empty', quantity: 1 }]);
    expect((await call(await member(), 'POST', `/api/console/jobs/${job.id}/close`)).status).toBe(200);
    const stored = await testDb().selectFrom('job_result_lines').selectAll().where('job_id', '=', job.id).executeTakeFirstOrThrow();
    expect(stored.unknown_reason).toBe('conversion_empty');
  });

  it('matches mappings keyed by barcode_ean when a rule outputs 12 digits in UPC/EAN mode', async () => {
    await addRule({ pattern: '^upc(\\d+)$', codeTemplate: '$1' });
    await addGlobal('0036000291452', 'SKU-EAN');
    const { token } = await seedJob({ normalizeUpcEan: true });
    await join(token);
    expect((await scan(token, 'upc036000291452')).resolution).toMatchObject({ sku: 'SKU-EAN', convertedCode: '0036000291452' });
  });

  it('groups by converted code with the multiplier when SKU resolution is off', async () => {
    await addRule({ id: 'am', ...AM });
    const { job, token } = await seedJob({ skuResolution: false });
    await join(token);
    await scan(token, 'am-1234');
    await scan(token, 'AM-1234#QTY5', 2);
    const r = await scan(token, 'AM1234');
    expect(r).toMatchObject({ effectiveQuantity: 1, skuTotal: 12, resolution: { sku: null, convertedCode: 'AM1234', multiplier: 1 } });
    const { lines } = await summary(await member(), job.id);
    expect(lines).toMatchObject([{ lineKey: 'barcode:AM1234', lineType: 'barcode', quantity: 12 }]);
    expect(lines[0]?.barcodes).toHaveLength(3);
  });

  it('warns about duplicates on the converted code', async () => {
    await addRule(AM);
    const { token } = await seedJob({ duplicateWarning: true });
    await join(token);
    expect((await scan(token, 'am-1234')).alreadyScanned).toBe(false);
    expect((await scan(token, 'AM-1234#QTY5')).alreadyScanned).toBe(true);
    expect((await scan(token, 'AM-999')).alreadyScanned).toBe(false);
  });

  it('reads old-format frozen rows with defaults', async () => {
    const { job } = await seedJob();
    const db = testDb();
    await db.updateTable('jobs').set({ status: 'closed' }).where('id', '=', job.id).execute();
    await db
      .insertInto('job_result_lines')
      .values({ job_id: job.id, line_key: 'sku:OLD', line_type: 'sku', sku: 'OLD', display_name: 'Old', quantity: 4, barcodes: JSON.stringify([{ barcode: '111', source: 'global_mapping' }]), unknown_reason: null, frozen_at: 't', location: null })
      .execute();
    const { frozen, lines } = await summary(await member(), job.id);
    expect(frozen).toBe(true);
    expect(lines[0]?.barcodes).toEqual([{ barcode: '111', source: 'global_mapping', ruleId: null, convertedCode: '111', multiplier: 1, effectiveQuantity: 4, warnings: [] }]);
  });
});

describe('freezing', () => {
  it('freezes the rule info and ignores later rule changes until a re-freeze', async () => {
    const ruleId = await addRule({ pattern: '^q-(\\d+)$', codeTemplate: 'Q$1', qtyTemplate: '2' });
    await addGlobal('Q10', 'SKU-Q');
    const { job, token } = await seedJob();
    await join(token);
    await scan(token, 'q-10', 3);
    expect((await call(await member(), 'POST', `/api/console/jobs/${job.id}/close`)).status).toBe(200);

    const stored = async () => testDb().selectFrom('job_result_lines').selectAll().where('job_id', '=', job.id).executeTakeFirstOrThrow();
    expect(JSON.parse((await stored()).barcodes)).toEqual([
      { barcode: 'q-10', source: 'global_mapping', ruleId, convertedCode: 'Q10', multiplier: 2, effectiveQuantity: 6, warnings: [] },
    ]);
    expect((await stored()).quantity).toBe(6);

    await testDb().updateTable('conversion_rules').set({ qty_template: '5' }).where('id', '=', ruleId).execute();
    expect((await summary(await member(), job.id)).lines[0]?.quantity).toBe(6);

    expect((await call(await admin(), 'POST', `/api/console/jobs/${job.id}/refreeze`)).status).toBe(200);
    expect((await stored()).quantity).toBe(15);
    expect((await summary(await member(), job.id)).lines[0]?.barcodes[0]).toMatchObject({ multiplier: 5, effectiveQuantity: 15 });
  });

  it('exposes the per-barcode conversion fields on the external summary API', async () => {
    const ruleId = await addRule(AM);
    const { job, token } = await seedJob();
    await join(token);
    await scan(token, 'AM-8#QTY2');
    const key = await importJWK(inject('mockOidcPrivateJwk'), 'RS256');
    const bearer = await new SignJWT({ typ: 'Bearer', ...roleClaims([env.API_READ_ROLES]) })
      .setProtectedHeader({ alg: 'RS256', kid: inject('mockOidcPrivateJwk').kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('external-system')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    const res = await SELF.fetch(`https://example.com/api/v1/jobs/${job.id}/summary`, { headers: { authorization: `Bearer ${bearer}` } });
    expect(res.status).toBe(200);
    const body = await res.json<{ lines: Line[] }>();
    expect(body.lines[0]).toMatchObject({ quantity: 2, unknownReason: 'unmapped' });
    expect(body.lines[0]?.barcodes).toEqual([
      { barcode: 'AM-8#QTY2', source: null, ruleId, convertedCode: 'AM8', multiplier: 2, effectiveQuantity: 2, warnings: [] },
    ]);
  });
});

describe('scanner API', () => {
  it('reports the converted code, rule, multiplier and effective quantity, and skuTotal is the effective total', async () => {
    const ruleId = await addRule(AM);
    await addGlobal('AM4321', 'SKU-S');
    const { token } = await seedJob();
    await join(token);
    const first = await scan(token, 'AM-4321#QTY5', 3);
    expect(first).toMatchObject({
      result: 'inserted',
      effectiveQuantity: 15,
      skuTotal: 15,
      resolution: { sku: 'SKU-S', convertedCode: 'AM4321', ruleId, multiplier: 5, warnings: [] },
    });
    expect(await scan(token, 'am4321')).toMatchObject({ effectiveQuantity: 1, skuTotal: 16 });

    const res = await SELF.fetch(`https://example.com/api/scan/state?token=${token}&deviceId=dev-1`);
    const state = await res.json<{ recentEvents: Array<{ barcode: string; quantity: number; effectiveQuantity: number | null; skuTotal: number | null; resolution: Resolution | null }> }>();
    const ev = state.recentEvents.find((e) => e.barcode === 'AM-4321#QTY5');
    expect(ev).toMatchObject({ quantity: 3, effectiveQuantity: 15, skuTotal: 16, resolution: { convertedCode: 'AM4321', multiplier: 5 } });
  });

  it('stores a scanner-created mapping under the converted code', async () => {
    await addRule({ pattern: '^zq-(\\d+)$', codeTemplate: 'ZQ$1' });
    const { job, token } = await seedJob();
    await join(token);
    expect((await scan(token, 'zq-77')).resolution?.sku).toBeNull();

    const res = await post('mappings', { token, deviceId: 'dev-1', barcode: 'zq-77', sku: 'SKU-ZQ' });
    expect(res.status).toBe(201);
    const body = await res.json<{ resolution: Resolution; skuTotal: number }>();
    expect(body).toMatchObject({ skuTotal: 1, resolution: { sku: 'SKU-ZQ', convertedCode: 'ZQ77' } });

    const stored = await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute();
    expect(stored.map((m) => m.barcode_norm)).toEqual(['ZQ77']);
    // Every spelling the rule folds into ZQ77 resolves now, including one this device never scanned.
    expect((await scan(token, 'zq-77')).resolution?.sku).toBe('SKU-ZQ');
    expect((await scan(token, 'ZQ77')).resolution?.sku).toBe('SKU-ZQ');
  });

  it('refuses to map a barcode the rule rewrites to nothing', async () => {
    await addRule({ pattern: '^ne(\\d+)?$', codeTemplate: '$1' });
    const { token } = await seedJob();
    await join(token);
    await scan(token, 'ne');
    const res = await post('mappings', { token, deviceId: 'dev-1', barcode: 'ne', sku: 'SKU-NE' });
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('conversion_empty');
  });
});

describe('rule changes and open jobs', () => {
  it('touchOpenJobsBatchQueries moves updated_at of open and paused jobs only', async () => {
    const db = testDb();
    const open = (await seedJob()).job;
    const paused = (await seedJob()).job;
    const closed = (await seedJob()).job;
    await db.updateTable('jobs').set({ status: 'paused' }).where('id', '=', paused.id).execute();
    await db.updateTable('jobs').set({ status: 'closed' }).where('id', '=', closed.id).execute();
    const before = await db.selectFrom('jobs').select(['id', 'updated_at']).where('id', 'in', [open.id, paused.id, closed.id]).execute();

    const later = '2099-01-01T00:00:00.000Z';
    await runBatch(env.DB, touchOpenJobsBatchQueries(db, later));

    const after = new Map((await db.selectFrom('jobs').select(['id', 'updated_at']).where('id', 'in', [open.id, paused.id, closed.id]).execute()).map((j) => [j.id, j.updated_at]));
    expect(after.get(open.id)).toBe(later);
    expect(after.get(paused.id)).toBe(later);
    expect(after.get(closed.id)).toBe(before.find((j) => j.id === closed.id)?.updated_at);
  });

  it('change_log accepts conversion_rule entries and keeps counting', async () => {
    const db = testDb();
    const insert = () =>
      db.insertInto('change_log').values({ entity_type: 'conversion_rule', entity_id: 'r', job_id: null, change: 'created', actor: 'a', reason: null, at: 't' }).executeTakeFirstOrThrow();
    await insert();
    const rows = await db.selectFrom('change_log').select('seq').orderBy('seq', 'asc').execute();
    expect(rows.length).toBeGreaterThan(0);
    await insert();
    const after = await db.selectFrom('change_log').select('seq').orderBy('seq', 'desc').limit(1).executeTakeFirstOrThrow();
    expect(after.seq).toBeGreaterThan(rows.at(-1)?.seq ?? 0);
  });
});
