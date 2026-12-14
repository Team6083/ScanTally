import { SELF, env } from 'cloudflare:test';
import { importJWK, SignJWT } from 'jose';
import { beforeEach, describe, expect, inject, it } from 'vitest';
import { roleClaims } from './roleClaims';
import { idpRefreshCalls, seedJob, sessionFor, testDb, type TestSession } from './helpers';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);
const admin = () => sessionFor('admin-sub', 'Admin Person', [env.ADMIN_ROLES]);

function call(session: TestSession, method: string, path: string, body?: unknown, contentType = 'application/json') {
  return SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const R = '/api/console/conversion-rules';
const AM = { name: 'AM', pattern: '^am-?(\\d+)(?:#QTY(\\d+))?$', caseInsensitive: true, codeTemplate: 'AM$1', qtyTemplate: '$2', enabled: true };

async function create(session: TestSession, over: Record<string, unknown> = {}) {
  const res = await call(session, 'POST', R, { ...AM, testedSamples: ['am-1'], ...over });
  expect(res.status).toBe(201);
  return (await res.json<{ id: string }>()).id;
}
interface RuleDto { outputCase: string; id: string; position: number; name: string; enabled: boolean; updatedBySub: string }
const list = async () => (await (await call(await member(), 'GET', R)).json<{ rules: RuleDto[] }>()).rules;
const changeLog = () => testDb().selectFrom('change_log').selectAll().where('entity_type', '=', 'conversion_rule').orderBy('seq').execute();

async function scanInto(token: string, barcode: string, quantity = 1) {
  const post = (p: string, b: unknown) => SELF.fetch(`https://example.com/api/scan/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  await post('session', { token, deviceId: 'dev-1', scannerName: 'A' });
  const res = await post('events', { token, deviceId: 'dev-1', events: [{ id: crypto.randomUUID(), kind: 'scan', barcode, quantity, clientScannedAt: new Date().toISOString() }] });
  expect(res.status).toBe(200);
}

beforeEach(async () => {
  await testDb().deleteFrom('conversion_rules').execute();
  await testDb().deleteFrom('change_log').where('entity_type', '=', 'conversion_rule').execute();
  await testDb().deleteFrom('barcode_mappings').execute();
});

describe('conversion rules CRUD', () => {
  it('lets members read but not write, and checks the role before anything else', async () => {
    const m = await member();
    expect((await call(m, 'GET', R)).status).toBe(200);
    expect((await call(m, 'POST', R, { ...AM, testedSamples: ['x'] })).status).toBe(403);
    const id = await create(await admin());
    expect((await call(m, 'PATCH', `${R}/${id}`, { enabled: false })).status).toBe(403);
    expect((await call(m, 'DELETE', `${R}/${id}`)).status).toBe(403);
    expect((await call(m, 'POST', `${R}/reorder`, { ids: [id] })).status).toBe(403);
    expect((await call(m, 'POST', `${R}/impact`, { rules: [] })).status).toBe(403);
    expect((await call(m, 'POST', `${R}/import?dryRun=false`, { version: 1, rules: [] })).status).toBe(403);
  });

  it('stores outputCase, lists it, and needs tested samples to change it', async () => {
    const a = await admin();
    const id = await create(a, { outputCase: 'upper' });
    const plain = await create(a, { name: 'Plain' });
    expect(await list()).toMatchObject([{ id, outputCase: 'upper' }, { id: plain, outputCase: 'none' }]);

    const untested = await call(a, 'PATCH', `${R}/${id}`, { outputCase: 'lower' });
    expect(untested.status).toBe(400);
    expect((await untested.json<{ error: { code: string } }>()).error.code).toBe('untested');
    expect((await call(a, 'PATCH', `${R}/${id}`, { outputCase: 'lower', testedSamples: ['am-1'] })).status).toBe(200);
    expect((await list())[0]).toMatchObject({ outputCase: 'lower' });
    expect((await call(a, 'PATCH', `${R}/${id}`, { outputCase: 'shout', testedSamples: ['am-1'] })).status).toBe(400);
  });

  it('forces an IdP re-verification on writes', async () => {
    const a = await admin();
    expect(await idpRefreshCalls(a)).toBe(0);
    await create(a);
    expect(await idpRefreshCalls(a)).toBe(1);
  });

  it('creates at the end, patches, deletes, with change_log and updated_by', async () => {
    const a = await admin();
    const first = await create(a);
    const second = await create(a, { name: 'Second' });
    expect((await list()).map((r) => [r.id, r.position])).toEqual([[first, 1], [second, 2]]);

    expect((await call(a, 'PATCH', `${R}/${second}`, { name: 'Renamed', enabled: false })).status).toBe(200);
    const patched = (await list())[1];
    expect(patched).toMatchObject({ name: 'Renamed', enabled: false, updatedBySub: 'admin-sub' });

    expect((await call(a, 'DELETE', `${R}/${first}`)).status).toBe(200);
    expect((await list()).map((r) => r.id)).toEqual([second]);
    expect((await call(a, 'DELETE', `${R}/${first}`)).status).toBe(404);
    expect((await changeLog()).map((r) => [r.entity_id, r.change])).toEqual([[first, 'created'], [second, 'created'], [second, 'updated'], [first, 'deleted']]);
  });

  it('rejects saving matching changes without tested samples, but not a toggle or rename', async () => {
    const a = await admin();
    const untested = await call(a, 'POST', R, { ...AM, testedSamples: [] });
    expect(untested.status).toBe(400);
    expect((await untested.json<{ error: { code: string } }>()).error.code).toBe('untested');
    expect((await call(a, 'POST', R, AM)).status).toBe(400);
    expect((await call(a, 'POST', R, { ...AM, testedSamples: ['   '] })).status).toBe(400);

    const id = await create(a);
    const patch = await call(a, 'PATCH', `${R}/${id}`, { codeTemplate: 'X$1' });
    expect((await patch.json<{ error: { code: string } }>()).error.code).toBe('untested');
    expect((await call(a, 'PATCH', `${R}/${id}`, { codeTemplate: 'X$1', testedSamples: ['am-1'] })).status).toBe(200);
    expect((await call(a, 'PATCH', `${R}/${id}`, { enabled: false })).status).toBe(200);
  });

  it('rejects an invalid regex or template with structured errors', async () => {
    const a = await admin();
    const bad = await call(a, 'POST', R, { ...AM, pattern: '(', testedSamples: ['x'] });
    expect(bad.status).toBe(400);
    const body = await bad.json<{ error: { code: string; details: { errors: Array<{ errors: Array<{ code: string }> }> } } }>();
    expect(body.error.code).toBe('invalid_rule');
    expect(body.error.details.errors[0]?.errors[0]?.code).toBe('pattern_invalid');

    const tpl = await call(a, 'POST', R, { ...AM, codeTemplate: 'AM$5', testedSamples: ['x'] });
    expect((await tpl.json<{ error: { details: { errors: Array<{ errors: Array<{ code: string; detail: string }> }> } } }>()).error.details.errors[0]?.errors).toEqual([
      { code: 'code_template_unknown_group', detail: '$5' },
    ]);

    const id = await create(a);
    expect((await call(a, 'PATCH', `${R}/${id}`, { pattern: '^(a)$', codeTemplate: '$2', testedSamples: ['a'] })).status).toBe(400);
    expect((await list()).map((r) => r.id)).toEqual([id]);
  });

  it('reorders only with exactly the current ids', async () => {
    const a = await admin();
    const [x, y, z] = [await create(a), await create(a, { name: 'Y' }), await create(a, { name: 'Z' })] as [string, string, string];
    expect((await call(a, 'POST', `${R}/reorder`, { ids: [x, y] })).status).toBe(409);
    expect((await call(a, 'POST', `${R}/reorder`, { ids: [x, y, 'nope'] })).status).toBe(409);
    expect((await call(a, 'POST', `${R}/reorder`, { ids: [x, x, y] })).status).toBe(400);
    expect((await call(a, 'POST', `${R}/reorder`, { ids: [z, x, y] })).status).toBe(200);
    expect((await list()).map((r) => [r.id, r.position])).toEqual([[z, 1], [x, 2], [y, 3]]);
    // x and y moved, z moved too (3 -> 1): all three are logged; z was created, so 3 created + 3 updated
    expect((await changeLog()).filter((r) => r.change === 'updated')).toHaveLength(3);
  });

  it('bumps updated_at of open and paused jobs but not closed ones', async () => {
    const open = (await seedJob({ name: 'open' })).job;
    const closed = (await seedJob({ name: 'closed' })).job;
    const old = '2020-01-01T00:00:00.000Z';
    await testDb().updateTable('jobs').set({ updated_at: old }).execute();
    await testDb().updateTable('jobs').set({ status: 'closed' }).where('id', '=', closed.id).execute();
    await create(await admin());
    const at = async (id: string) => (await testDb().selectFrom('jobs').select('updated_at').where('id', '=', id).executeTakeFirstOrThrow()).updated_at;
    expect(await at(open.id)).not.toBe(old);
    expect(await at(closed.id)).toBe(old);
  });
});

describe('test, convert and impact', () => {
  it('tests a draft rule set, resolves globally, and reports shadowing and EAN differences', async () => {
    const a = await admin();
    expect((await call(a, 'POST', '/api/console/mappings', { barcode: 'AM1234', sku: 'SKU-AM' })).status).toBe(201);
    await testDb().insertInto('sku_refs').values({ sku: 'REF-1', name: 'Ref', imported_at: new Date().toISOString() }).execute();
    const res = await call(await member(), 'POST', `${R}/test`, {
      rules: [
        { id: 'c1', ...AM },
        { id: 'c2', pattern: '^am', codeTemplate: 'ZZ', qtyTemplate: null },
        { id: 'c3', pattern: '^upc(\\d+)$', codeTemplate: '$1' },
      ],
      samples: ['am-1234#QTY5', 'REF-1', 'upc036000291452', '  ', 'LOC-1'],
    });
    expect(res.status).toBe(200);
    const { results } = await res.json<{ results: Array<{ input: string; normalized: string | null; error: string | null; result: { convertedCode: string; ruleId: string | null; multiplier: number; sku: string | null; unknownReason: string | null } | null; eanResult: unknown; shadowed: unknown[] }> }>();
    expect(results[0]).toMatchObject({ normalized: 'am-1234#QTY5', result: { convertedCode: 'AM1234', ruleId: 'c1', multiplier: 5, sku: 'SKU-AM' }, eanResult: null, shadowed: [{ ruleId: 'c2', shadowedBy: 'c1' }] });
    expect(results[1]?.result).toMatchObject({ ruleId: null, sku: 'REF-1' });
    expect(results[2]?.result).toMatchObject({ convertedCode: '036000291452', sku: null, unknownReason: 'unmapped' });
    expect(results[2]?.eanResult).toMatchObject({ convertedCode: '0036000291452' });
    expect(results[3]).toMatchObject({ normalized: null, error: 'empty', result: null });
    expect(results[4]?.result).toMatchObject({ convertedCode: 'LOC-1', ruleId: null });
  });

  it('answers a draft with an invalid rule with per-rule errors, and uses stored rules when none are given', async () => {
    const bad = await call(await member(), 'POST', `${R}/test`, { rules: [{ id: 'ok', pattern: 'a', codeTemplate: 'b' }, { id: 'bad', pattern: '(', codeTemplate: 'b' }], samples: ['a'] });
    expect(bad.status).toBe(400);
    expect((await bad.json<{ error: { details: { errors: Array<{ index: number; id: string }> } } }>()).error.details.errors).toMatchObject([{ index: 1, id: 'bad' }]);

    const id = await create(await admin());
    const ok = await call(await member(), 'POST', `${R}/test`, { samples: ['am-9'] });
    expect((await ok.json<{ results: Array<{ result: { ruleId: string } }> }>()).results[0]?.result.ruleId).toBe(id);
  });

  it('hints the converted barcode without writing', async () => {
    await create(await admin());
    const job = (await seedJob({ normalizeUpcEan: true })).job;
    const res = await call(await member(), 'POST', `${R}/convert`, { barcodes: ['am-12', 'plain', ' '] });
    expect((await res.json<{ results: unknown[] }>()).results).toEqual([
      { barcode: 'am-12', convertedBarcode: 'AM12' },
      { barcode: 'plain', convertedBarcode: null },
      { barcode: ' ', convertedBarcode: null },
    ]);
    const ean = await call(await member(), 'POST', `${R}/convert`, { barcodes: ['am-12'], jobId: job.id });
    expect((await ean.json<{ results: Array<{ convertedBarcode: string }> }>()).results[0]?.convertedBarcode).toBe('AM12');
    expect((await call(await member(), 'POST', `${R}/convert`, { barcodes: ['a'], jobId: 'nope' })).status).toBe(404);
  });

  it('reports impact on open jobs only, with the first changes', async () => {
    const a = await admin();
    await call(a, 'POST', '/api/console/mappings', { barcode: 'AM1234', sku: 'SKU-AM' });
    const open = await seedJob({ name: 'Open one' });
    const closed = await seedJob({ name: 'Closed one' });
    await scanInto(open.token, 'AM-1234');
    await scanInto(open.token, 'AM-1234#QTY5');
    await scanInto(open.token, 'other');
    await scanInto(closed.token, 'AM-1234');
    await testDb().updateTable('jobs').set({ status: 'closed' }).where('id', '=', closed.job.id).execute();

    const res = await call(a, 'POST', `${R}/impact`, { rules: [AM] });
    expect(res.status).toBe(200);
    const body = await res.json<{ jobsAffected: number; barcodesAffected: number; changes: Array<{ jobId: string; jobName: string; barcode: string; before: { convertedCode: string; sku: string | null; lineType: string }; after: { convertedCode: string; multiplier: number; sku: string | null; lineType: string } }> }>();
    expect(body).toMatchObject({ jobsAffected: 1, barcodesAffected: 2 });
    expect(body.changes.map((c) => c.barcode)).toEqual(['AM-1234', 'AM-1234#QTY5']);
    expect(body.changes[1]).toMatchObject({
      jobId: open.job.id,
      jobName: 'Open one',
      before: { convertedCode: 'AM-1234#QTY5', sku: null, lineType: 'unknown' },
      after: { convertedCode: 'AM1234', multiplier: 5, sku: 'SKU-AM', lineType: 'sku' },
    });

    // No-op draft (same as stored rules, i.e. none) changes nothing.
    expect(await (await call(a, 'POST', `${R}/impact`, { rules: [] })).json()).toEqual({ jobsAffected: 0, barcodesAffected: 0, changes: [] });
    expect((await call(a, 'POST', `${R}/impact`, { rules: [{ ...AM, pattern: '(' }] })).status).toBe(400);
  });
});

describe('export and import', () => {
  it('round-trips through export, a dry run and a replace', async () => {
    const a = await admin();
    await create(a);
    await create(a, { name: 'Off', pattern: '^x$', codeTemplate: 'y', qtyTemplate: null, enabled: false });
    const exported = await (await call(await member(), 'GET', `${R}/export.json`)).json<{ version: number; rules: Array<{ name: string; enabled: boolean }> }>();
    expect(exported.version).toBe(1);
    expect(exported.rules.map((r) => r.name)).toEqual(['AM', 'Off']);

    const incoming = { version: 1, rules: [{ name: 'One', pattern: '^1$', codeTemplate: 'a' }, { name: 'Bad', pattern: '(', codeTemplate: 'b' }] };
    const before = await list();
    const dry = await call(a, 'POST', `${R}/import?dryRun=true`, incoming);
    expect(dry.status).toBe(200);
    const preview = await dry.json<{ valid: boolean; rules: Array<{ errors: unknown[] }>; counts: unknown }>();
    expect(preview).toMatchObject({ valid: false, counts: { current: 2, incoming: 2, invalid: 1 } });
    expect(preview.rules[1]?.errors).toHaveLength(1);
    expect(await list()).toEqual(before);

    const refused = await call(a, 'POST', `${R}/import?dryRun=false`, incoming);
    expect(refused.status).toBe(400);
    expect(await list()).toEqual(before);

    const good = { version: 1, rules: [{ name: 'One', pattern: '^1$', codeTemplate: 'a' }, { name: 'Two', pattern: '^2$', codeTemplate: 'b', enabled: false }] };
    expect((await call(a, 'POST', `${R}/import?dryRun=false`, good)).status).toBe(200);
    expect((await list()).map((r) => [r.name, r.position, r.enabled])).toEqual([['One', 1, true], ['Two', 2, false]]);
    const log = await changeLog();
    expect(log.filter((r) => r.change === 'deleted')).toHaveLength(2);
    expect(log.filter((r) => r.change === 'created')).toHaveLength(4);
  });

  it('round-trips outputCase and imports a version 1 file without it as none', async () => {
    const a = await admin();
    await create(a, { outputCase: 'lower' });
    const exported = await (await call(await member(), 'GET', `${R}/export.json`)).json<{ version: number; rules: Array<{ outputCase: string }> }>();
    expect(exported).toMatchObject({ version: 1, rules: [{ outputCase: 'lower' }] });

    expect((await call(a, 'POST', `${R}/import?dryRun=false`, { version: 1, rules: [{ name: 'Old', pattern: '^1$', codeTemplate: 'a' }] })).status).toBe(200);
    expect(await list()).toMatchObject([{ name: 'Old', outputCase: 'none' }]);
    expect((await call(a, 'POST', `${R}/import?dryRun=false`, exported)).status).toBe(200);
    expect(await list()).toMatchObject([{ outputCase: 'lower' }]);
  });

  it('applies a draft outputCase in /test', async () => {
    const res = await call(await member(), 'POST', `${R}/test`, {
      rules: [{ pattern: '^ab-(\\d+)$', codeTemplate: 'AB$1', outputCase: 'lower', caseInsensitive: true }],
      samples: ['AB-7'],
    });
    expect((await res.json<{ results: Array<{ result: { convertedCode: string } }> }>()).results[0]?.result.convertedCode).toBe('ab7');
  });

  it('does not force re-verification for a dry run, only for the replace', async () => {
    const a = await admin();
    await call(a, 'POST', `${R}/import?dryRun=true`, { version: 1, rules: [] });
    expect(await idpRefreshCalls(a)).toBe(0);
    await call(a, 'POST', `${R}/import?dryRun=false`, { version: 1, rules: [] });
    expect(await idpRefreshCalls(a)).toBe(1);
  });
});

describe('convertedBarcode hints on mappings', () => {
  it('is returned for global and job mappings and CSV dry runs, null when no rule rewrites', async () => {
    const a = await admin();
    await create(a);
    const created = await call(a, 'POST', '/api/console/mappings', { barcode: 'am-77', sku: 'S1' });
    expect(await created.json()).toMatchObject({ convertedBarcode: 'AM77' });
    const plain = await call(a, 'POST', '/api/console/mappings', { barcode: 'plain', sku: 'S2' });
    expect(await plain.json()).toMatchObject({ convertedBarcode: null });

    const dry = await call(a, 'POST', '/api/console/mappings/import?dryRun=true', 'barcode,sku\nAM-5,S3\nzzz,S4\n,S5\n', 'text/csv');
    const { diff } = await dry.json<{ diff: Array<{ status: string; convertedBarcode?: string | null }> }>();
    expect(diff.map((r) => [r.status, r.convertedBarcode])).toEqual([['add', 'AM5'], ['add', null], ['rejected', undefined]]);

    const { job } = await seedJob();
    const jm = await call(await member(), 'POST', `/api/console/jobs/${job.id}/mappings`, { barcode: 'AM-8', sku: 'S6' });
    expect(await jm.json()).toMatchObject({ convertedBarcode: 'AM8' });
    const jdry = await call(await member(), 'POST', `/api/console/jobs/${job.id}/mappings/import?dryRun=true`, 'barcode,sku\nam-9,S7\n', 'text/csv');
    expect((await jdry.json<{ diff: Array<{ convertedBarcode: string | null }> }>()).diff[0]?.convertedBarcode).toBe('AM9');
  });
});

describe('events carry conversion info', () => {
  async function bearer() {
    const jwk = inject('mockOidcPrivateJwk');
    const key = await importJWK(jwk, 'RS256');
    const token = await new SignJWT({ typ: 'Bearer', ...roleClaims([env.API_READ_ROLES]) })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('external-system')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    return { authorization: `Bearer ${token}` };
  }

  it('serves rules and per-event fields on the external API, frozen for closed jobs', async () => {
    const a = await admin();
    const ruleId = await create(a);
    const { job, token } = await seedJob();
    await scanInto(token, 'AM-5#QTY4', 2);
    await scanInto(token, 'plain');

    const rules = await (await SELF.fetch('https://example.com/api/v1/conversion-rules', { headers: await bearer() })).json<{ rules: Array<{ id: string; position: number; enabled: boolean; outputCase: string; updatedAt: string }> }>();
    expect(rules.rules).toMatchObject([{ id: ruleId, position: 1, enabled: true, outputCase: 'none' }]);

    const events = async () =>
      (await (await SELF.fetch(`https://example.com/api/v1/jobs/${job.id}/events`, { headers: await bearer() })).json<{ events: Array<{ barcodeRaw: string; convertedCode: string; ruleId: string | null; multiplier: number; effectiveQuantity: number; warnings: string[] }> }>()).events;
    const open = await events();
    expect(open.find((e) => e.barcodeRaw === 'AM-5#QTY4')).toMatchObject({ convertedCode: 'AM5', ruleId, multiplier: 4, effectiveQuantity: 8, warnings: [] });
    expect(open.find((e) => e.barcodeRaw === 'plain')).toMatchObject({ convertedCode: 'plain', ruleId: null, multiplier: 1, effectiveQuantity: 1 });

    // Closing freezes the result; later rule changes no longer move events of keys that were frozen.
    expect((await call(await member(), 'POST', `/api/console/jobs/${job.id}/close`)).status).toBe(200);
    expect((await call(a, 'PATCH', `${R}/${ruleId}`, { enabled: false })).status).toBe(200);
    const closed = await events();
    expect(closed.find((e) => e.barcodeRaw === 'AM-5#QTY4')).toMatchObject({ convertedCode: 'AM5', ruleId, multiplier: 4, effectiveQuantity: 8 });
  });

  it('adds the fields to the console events list and the CSV', async () => {
    await create(await admin());
    const { job, token } = await seedJob();
    await scanInto(token, 'am-3#QTY2', 3);
    const res = await call(await member(), 'GET', `/api/console/jobs/${job.id}/events`);
    const { events } = await res.json<{ events: Array<{ barcode_raw: string; convertedCode: string; multiplier: number; effectiveQuantity: number; warnings: string[]; ruleId: string }> }>();
    expect(events[0]).toMatchObject({ barcode_raw: 'am-3#QTY2', convertedCode: 'AM3', multiplier: 2, effectiveQuantity: 6, warnings: [] });
    const csv = await (await call(await member(), 'GET', `/api/console/jobs/${job.id}/export/events.csv`)).text();
    const [header, row] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(header).toMatch(/,converted_code,rule_id,multiplier,effective_quantity,warnings$/);
    expect(row).toMatch(/,AM3,[^,]+,2,6,$/);
  });
});
