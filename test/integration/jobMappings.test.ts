import { SELF, env } from 'cloudflare:test';
import { importJWK, SignJWT } from 'jose';
import { describe, expect, inject, it } from 'vitest';
import { roleClaims } from './roleClaims';
import { applyJobMappingCsvImport, createJobMapping, DuplicateJobMappingError } from '../../src/db/jobBarcodeMappings';
import { seedJob, sessionFor, testDb, type TestSession } from './helpers';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);
const admin = () => sessionFor('admin-sub', 'Admin Person', [env.ADMIN_ROLES]);

function call(session: TestSession, method: string, path: string, body?: unknown, contentType = 'application/json') {
  return SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function scan(token: string, barcode: string, deviceId = 'device-1') {
  await SELF.fetch('https://example.com/api/scan/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, deviceId, scannerName: 'Alice' }),
  });
  const res = await SELF.fetch('https://example.com/api/scan/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token,
      deviceId,
      events: [{ id: crypto.randomUUID(), kind: 'scan', barcode, clientScannedAt: new Date().toISOString() }],
    }),
  });
  const body = await res.json<{ results: Array<{ resolution: { sku: string | null; unknownReason: string | null; source: string | null } | null }> }>();
  return body.results[0]?.resolution;
}

async function addGlobal(barcode: string, sku: string) {
  const res = await call(await admin(), 'POST', '/api/console/mappings', { barcode, sku });
  expect(res.status).toBe(201);
}

async function addJobMapping(session: TestSession, jobId: string, body: Record<string, unknown>) {
  return call(session, 'POST', `/api/console/jobs/${jobId}/mappings`, body);
}

type SummaryBody = {
  lines: Array<{ sku: string | null; quantity: number; lineType: string; barcodes: Array<{ barcode: string; source: string | null }> }>;
};

async function summary(session: TestSession, jobId: string) {
  return (await (await call(session, 'GET', `/api/console/jobs/${jobId}/summary`)).json()) as SummaryBody;
}

describe('job mappings: layered resolution', () => {
  it('a job mapping wins in its own job while other jobs fall back to the global mapping', async () => {
    await addGlobal('7001', 'SKU-GLOBAL');
    const a = await seedJob({ name: 'Job A' });
    const b = await seedJob({ name: 'Job B' });
    expect((await addJobMapping(await member(), a.job.id, { barcode: '7001', sku: 'SKU-JOB-A' })).status).toBe(201);

    expect(await scan(a.token, '7001')).toMatchObject({ sku: 'SKU-JOB-A', source: 'job_mapping' });
    expect(await scan(b.token, '7001')).toMatchObject({ sku: 'SKU-GLOBAL', source: 'global_mapping' });

    const session = await member();
    expect((await summary(session, a.job.id)).lines[0]?.barcodes).toMatchObject([{ barcode: '7001', source: 'job_mapping' }]);
    expect((await summary(session, b.job.id)).lines[0]?.barcodes).toMatchObject([{ barcode: '7001', source: 'global_mapping' }]);
  });

  it('resolves a sku_ref hit with the sku_ref source and unknowns with no source', async () => {
    const { job, token } = await seedJob();
    await call(await admin(), 'POST', '/api/console/skus/import?dryRun=false', 'sku,name\nSKU-LIST,Listed\n', 'text/csv');
    expect(await scan(token, 'SKU-LIST')).toMatchObject({ sku: 'SKU-LIST', source: 'sku_ref' });
    expect(await scan(token, 'mystery')).toMatchObject({ sku: null, unknownReason: 'unmapped', source: null });

    const lines = (await summary(await member(), job.id)).lines;
    expect(lines.find((l) => l.sku === 'SKU-LIST')?.barcodes[0]?.source).toBe('sku_ref');
    expect(lines.find((l) => l.lineType === 'unknown')?.barcodes[0]?.source).toBeNull();
  });

  it('a global change affects open jobs that do not override it, but not closed jobs', async () => {
    await addGlobal('7002', 'SKU-OLD');
    const open = await seedJob({ name: 'Open job' });
    const done = await seedJob({ name: 'Done job' });
    await scan(open.token, '7002');
    await scan(done.token, '7002');
    const m = await member();
    expect((await call(m, 'POST', `/api/console/jobs/${done.job.id}/close`)).status).toBe(200);

    const globalId = (await testDb().selectFrom('barcode_mappings').select('id').where('barcode_norm', '=', '7002').executeTakeFirstOrThrow()).id;
    expect((await call(await admin(), 'PATCH', `/api/console/mappings/${globalId}`, { sku: 'SKU-NEW' })).status).toBe(200);

    expect((await summary(m, open.job.id)).lines[0]?.sku).toBe('SKU-NEW');
    expect((await summary(m, done.job.id)).lines[0]?.sku).toBe('SKU-OLD');
  });

  it('an open job that overrides the barcode ignores the global change', async () => {
    await addGlobal('7003', 'SKU-G1');
    const { job, token } = await seedJob();
    await addJobMapping(await member(), job.id, { barcode: '7003', sku: 'SKU-J1' });
    await scan(token, '7003');
    const globalId = (await testDb().selectFrom('barcode_mappings').select('id').where('barcode_norm', '=', '7003').executeTakeFirstOrThrow()).id;
    await call(await admin(), 'PATCH', `/api/console/mappings/${globalId}`, { sku: 'SKU-G2' });
    expect((await summary(await member(), job.id)).lines[0]?.sku).toBe('SKU-J1');
  });

  it('EAN mode: a job mapping for the EAN form matches a UPC scan, and layers decide ambiguity independently', async () => {
    const { job, token } = await seedJob({ normalizeUpcEan: true });
    const m = await member();
    await addJobMapping(m, job.id, { barcode: '012345678905', sku: 'SKU-UPC' });
    // The API no longer lets both spellings be added, so seed the second row like legacy data.
    const now = new Date().toISOString();
    await testDb()
      .insertInto('job_barcode_mappings')
      .values({
        id: crypto.randomUUID(),
        job_id: job.id,
        barcode_norm: '0012345678905',
        barcode_ean: '0012345678905',
        sku: 'SKU-EAN',
        note: null,
        created_by_sub: 'legacy',
        created_at: now,
        updated_at: now,
        promoted_at: null,
      })
      .execute();
    // Two job mappings share the EAN key with different SKUs: ambiguous, no fall-through to global.
    await addGlobal('012345678905', 'SKU-GLOBAL');
    expect(await scan(token, '012345678905')).toMatchObject({ sku: null, unknownReason: 'ambiguous' });
    expect((await summary(m, job.id)).lines[0]?.lineType).toBe('unknown');
  });

  it('records the source of every barcode in the frozen result and keeps it after global changes', async () => {
    await addGlobal('7004', 'SKU-FROZEN');
    const { job, token } = await seedJob();
    await scan(token, '7004');
    const m = await member();
    await call(m, 'POST', `/api/console/jobs/${job.id}/close`);

    const stored = await testDb().selectFrom('job_result_lines').selectAll().where('job_id', '=', job.id).executeTakeFirstOrThrow();
    expect(JSON.parse(stored.barcodes)).toEqual([
      { barcode: '7004', source: 'global_mapping', ruleId: null, convertedCode: '7004', multiplier: 1, effectiveQuantity: 1, warnings: [] },
    ]);

    const globalId = (await testDb().selectFrom('barcode_mappings').select('id').where('barcode_norm', '=', '7004').executeTakeFirstOrThrow()).id;
    await call(await admin(), 'PATCH', `/api/console/mappings/${globalId}`, { sku: 'SKU-CHANGED' });
    expect((await summary(m, job.id)).lines[0]?.sku).toBe('SKU-FROZEN');
    // Re-freeze picks up the change.
    expect((await call(await admin(), 'POST', `/api/console/jobs/${job.id}/refreeze`)).status).toBe(200);
    expect((await summary(m, job.id)).lines[0]?.sku).toBe('SKU-CHANGED');
  });
});

describe('job mappings: permissions', () => {
  it('a member cannot write global mappings', async () => {
    const m = await member();
    expect((await call(m, 'POST', '/api/console/mappings', { barcode: '7100', sku: 'S' })).status).toBe(403);
    expect((await call(m, 'POST', '/api/console/mappings/import?dryRun=false', 'barcode,sku\n7100,S\n', 'text/csv')).status).toBe(403);
  });

  it('a member manages mappings of an open job, but not "also add to global"', async () => {
    const { job } = await seedJob();
    const m = await member();
    const created = await addJobMapping(m, job.id, { barcode: '7101', sku: 'S-1', note: 'n' });
    expect(created.status).toBe(201);
    const { id } = await created.json<{ id: string }>();
    expect((await call(m, 'PATCH', `/api/console/jobs/${job.id}/mappings/${id}`, { sku: 'S-2' })).status).toBe(200);
    expect((await addJobMapping(m, job.id, { barcode: '7102', sku: 'S-3', alsoGlobal: true })).status).toBe(403);
    expect((await call(m, 'POST', `/api/console/jobs/${job.id}/mappings/promote`, { mappingIds: [id] })).status).toBe(403);
    expect((await call(m, 'DELETE', `/api/console/jobs/${job.id}/mappings/${id}`)).status).toBe(200);
  });

  it('rejects duplicates, bad barcodes and the reserved location prefix', async () => {
    const { job } = await seedJob();
    const m = await member();
    expect((await addJobMapping(m, job.id, { barcode: '7103', sku: 'S' })).status).toBe(201);
    expect((await addJobMapping(m, job.id, { barcode: '7103', sku: 'S' })).status).toBe(400);
    const prefixed = await addJobMapping(m, job.id, { barcode: 'LOC-A1', sku: 'S' });
    expect(prefixed.status).toBe(400);
    expect((await prefixed.json<{ error: { code: string } }>()).error.code).toBe('location_prefix');
  });

  it('in a UPC/EAN job, refuses the other spelling of an already mapped barcode', async () => {
    const { job } = await seedJob({ normalizeUpcEan: true });
    const m = await member();
    expect((await addJobMapping(m, job.id, { barcode: '036000291452', sku: 'S-UPC' })).status).toBe(201);
    const res = await addJobMapping(m, job.id, { barcode: '0036000291452', sku: 'S-EAN' });
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('duplicate_mapping');
    const rows = await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute();
    expect(rows.map((r) => r.barcode_norm)).toEqual(['036000291452']);
  });

  it('without UPC/EAN normalization, both spellings are distinct barcodes', async () => {
    const { job } = await seedJob({ normalizeUpcEan: false });
    const m = await member();
    expect((await addJobMapping(m, job.id, { barcode: '036000291452', sku: 'S-UPC' })).status).toBe(201);
    expect((await addJobMapping(m, job.id, { barcode: '0036000291452', sku: 'S-EAN' })).status).toBe(201);
  });

  it('a lost race leaves no mapping, change log row or global mapping behind', async () => {
    const { job } = await seedJob({ normalizeUpcEan: true });
    const db = testDb();
    const base = { jobId: job.id, sku: 'S', note: null, createdBySub: 'sub', reason: null, now: new Date().toISOString(), mode: 'ean' as const };
    // Both callers have already passed their route-level check; only the insert is left.
    await createJobMapping(env.DB, db, { ...base, barcodeNorm: '036000291452', alsoGlobal: false, globalExists: false });
    await expect(
      createJobMapping(env.DB, db, { ...base, barcodeNorm: '0036000291452', sku: 'S2', alsoGlobal: true, globalExists: false }),
    ).rejects.toBeInstanceOf(DuplicateJobMappingError);
    expect(await db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute()).toHaveLength(1);
    expect(await db.selectFrom('change_log').selectAll().where('job_id', '=', job.id).where('entity_type', '=', 'job_mapping').execute()).toHaveLength(1);
    expect(await db.selectFrom('barcode_mappings').selectAll().where('barcode_norm', '=', '0036000291452').execute()).toHaveLength(0);
  });

  it('concurrent saves of the two spellings produce exactly one mapping', async () => {
    const { job } = await seedJob({ normalizeUpcEan: true });
    const m = await member();
    const results = await Promise.all([
      addJobMapping(m, job.id, { barcode: '036000291452', sku: 'S-UPC' }),
      addJobMapping(m, job.id, { barcode: '0036000291452', sku: 'S-EAN' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect(await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute()).toHaveLength(1);
  });

  it('closed job: a member is rejected, an admin must give a reason', async () => {
    const { job } = await seedJob();
    const m = await member();
    const a = await admin();
    const created = await addJobMapping(m, job.id, { barcode: '7104', sku: 'S-OLD' });
    const { id } = await created.json<{ id: string }>();
    await call(m, 'POST', `/api/console/jobs/${job.id}/close`);

    const base = `/api/console/jobs/${job.id}/mappings`;
    expect((await addJobMapping(m, job.id, { barcode: '7105', sku: 'S' })).status).toBe(403);
    expect((await call(m, 'PATCH', `${base}/${id}`, { sku: 'S-NEW', reason: 'x' })).status).toBe(403);
    expect((await call(m, 'DELETE', `${base}/${id}`, { reason: 'x' })).status).toBe(403);
    expect((await call(m, 'POST', `${base}/import?dryRun=false`, 'barcode,sku\n7106,S\n', 'text/csv')).status).toBe(403);

    const noReason = await call(a, 'PATCH', `${base}/${id}`, { sku: 'S-NEW' });
    expect(noReason.status).toBe(400);
    expect((await noReason.json<{ error: { code: string } }>()).error.code).toBe('reason_required');
    expect((await call(a, 'PATCH', `${base}/${id}`, { sku: 'S-NEW', reason: 'recount' })).status).toBe(200);
    expect((await call(a, 'POST', `${base}/import?dryRun=false`, 'barcode,sku\n7106,S\n', 'text/csv')).status).toBe(400);
    expect((await call(a, 'POST', `${base}/import?dryRun=false&reason=fix`, 'barcode,sku\n7106,S\n', 'text/csv')).status).toBe(200);
    expect((await call(a, 'DELETE', `${base}/${id}`)).status).toBe(400);
    expect((await call(a, 'DELETE', `${base}/${id}`, { reason: 'wrong' })).status).toBe(200);

    // The reason is recorded in the change log next to the actor.
    const logged = await testDb().selectFrom('change_log').selectAll().where('job_id', '=', job.id).where('entity_type', '=', 'job_mapping').where('reason', '=', 'recount').execute();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ change: 'updated', actor: 'admin-sub' });
  });

  it('a mapping edit on a closed job is a correction: no refreeze until an admin asks', async () => {
    const { job, token } = await seedJob();
    const m = await member();
    await scan(token, '7107');
    await call(m, 'POST', `/api/console/jobs/${job.id}/close`);
    const a = await admin();
    expect((await call(a, 'POST', `/api/console/jobs/${job.id}/mappings`, { barcode: '7107', sku: 'S-FIX', reason: 'late mapping' })).status).toBe(201);
    expect((await summary(m, job.id)).lines[0]?.lineType).toBe('unknown');
    await call(a, 'POST', `/api/console/jobs/${job.id}/refreeze`);
    expect((await summary(m, job.id)).lines[0]).toMatchObject({ sku: 'S-FIX', barcodes: [{ barcode: '7107', source: 'job_mapping' }] });
  });

  it('reads are open to members on closed jobs, and job mapping changes bump updated_at and the change feed', async () => {
    const { job } = await seedJob();
    const m = await member();
    const before = (await testDb().selectFrom('jobs').select('updated_at').where('id', '=', job.id).executeTakeFirstOrThrow()).updated_at;
    await new Promise((r) => setTimeout(r, 5));
    await addJobMapping(m, job.id, { barcode: '7108', sku: 'S' });
    const after = (await testDb().selectFrom('jobs').select('updated_at').where('id', '=', job.id).executeTakeFirstOrThrow()).updated_at;
    expect(after > before).toBe(true);

    const changes = await (await call(m, 'GET', `/api/console/jobs/${job.id}/changes`)).json<{ changes: Array<{ entity_type: string }> }>();
    expect(changes.changes.some((c) => c.entity_type === 'job_mapping')).toBe(true);

    await call(m, 'POST', `/api/console/jobs/${job.id}/close`);
    expect((await call(m, 'GET', `/api/console/jobs/${job.id}/mappings`)).status).toBe(200);
    expect((await call(m, 'GET', `/api/console/jobs/${job.id}/mappings/export.csv`)).status).toBe(200);
  });
});

describe('job mappings: CSV', () => {
  it('previews, rejects location-prefix rows, then applies', async () => {
    const { job } = await seedJob();
    const m = await member();
    const csv = 'barcode,sku,note\n7200,S-1,Blue\nLOC-A1,S-2,nope\n';
    const base = `/api/console/jobs/${job.id}/mappings/import`;

    const preview = await call(m, 'POST', `${base}?dryRun=true`, csv, 'text/csv');
    expect((await preview.json<{ diff: Array<{ status: string }> }>()).diff.map((d) => d.status)).toEqual(['add', 'rejected']);
    expect(await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute()).toHaveLength(0);

    expect((await call(m, 'POST', `${base}?dryRun=false`, csv, 'text/csv')).status).toBe(200);
    const rows = await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sku: 'S-1', note: 'Blue' });

    const exported = await (await call(m, 'GET', `/api/console/jobs/${job.id}/mappings/export.csv`)).text();
    expect(exported).toContain('7200,S-1,Blue');
  });
});

describe('job mappings: CSV in a UPC/EAN job', () => {
  it('rejects a row whose other spelling is already mapped or earlier in the file', async () => {
    const { job } = await seedJob({ normalizeUpcEan: true });
    const m = await member();
    expect((await addJobMapping(m, job.id, { barcode: '036000291452', sku: 'S-UPC' })).status).toBe(201);
    const csv = 'barcode,sku,note\n0036000291452,S-EAN,\n012345678905,S-1,\n0012345678905,S-2,\n';
    const base = `/api/console/jobs/${job.id}/mappings/import`;
    const preview = await call(m, 'POST', `${base}?dryRun=true`, csv, 'text/csv');
    const diff = (await preview.json<{ diff: Array<{ status: string; reason?: string }> }>()).diff;
    expect(diff.map((d) => [d.status, d.reason])).toEqual([
      ['rejected', 'duplicate_barcode'],
      ['add', undefined],
      ['rejected', 'duplicate_barcode'],
    ]);
    expect((await call(m, 'POST', `${base}?dryRun=false`, csv, 'text/csv')).status).toBe(200);
    const rows = await testDb().selectFrom('job_barcode_mappings').select('barcode_norm').where('job_id', '=', job.id).orderBy('barcode_norm').execute();
    expect(rows.map((r) => r.barcode_norm)).toEqual(['012345678905', '036000291452']);
  });

  it.each([true, false])('a barcode repeated in the file: first row saved, later row rejected (normalizeUpcEan=%s)', async (normalizeUpcEan) => {
    const { job } = await seedJob({ normalizeUpcEan });
    const m = await member();
    const csv = 'barcode,sku,note\n036000291452,S-1,\n036000291452,S-2,\n';
    const base = `/api/console/jobs/${job.id}/mappings/import`;
    type D = { diff: Array<{ status: string; rowNumber: number; reason?: string }> };
    const preview = (await (await call(m, 'POST', `${base}?dryRun=true`, csv, 'text/csv')).json<D>()).diff;
    expect(preview.map((d) => [d.status, d.rowNumber, d.reason])).toEqual([
      ['add', 2, undefined],
      ['rejected', 3, 'duplicate_barcode'],
    ]);
    const applied = (await (await call(m, 'POST', `${base}?dryRun=false`, csv, 'text/csv')).json<D>()).diff;
    expect(applied.map((d) => [d.status, d.rowNumber])).toEqual([['add', 2], ['rejected', 3]]);
    const rows = await testDb().selectFrom('job_barcode_mappings').select('sku').where('job_id', '=', job.id).execute();
    expect(rows.map((r) => r.sku)).toEqual(['S-1']);
  });

  it('apply reports only the add that lost, by row, and does not touch the job when nothing landed', async () => {
    const { job } = await seedJob({ normalizeUpcEan: false });
    const db = testDb();
    const now = () => new Date().toISOString();
    const add = (rowNumber: number, sku: string) => ({ status: 'add' as const, rowNumber, barcodeNorm: '7300', sku, note: null });
    // A stale diff in which two adds target one barcode: the second insert writes nothing.
    const skipped = await applyJobMappingCsvImport(env.DB, db, job.id, [add(2, 'S-1'), add(3, 'S-2')], new Map(), 'sub', null, now(), 'norm');
    expect([...skipped]).toEqual([3]);

    const touchedAt = (await db.selectFrom('jobs').select('updated_at').where('id', '=', job.id).executeTakeFirstOrThrow()).updated_at;
    await new Promise((r) => setTimeout(r, 5));
    const skippedAgain = await applyJobMappingCsvImport(env.DB, db, job.id, [add(2, 'S-3')], new Map(), 'sub', null, now(), 'norm');
    expect([...skippedAgain]).toEqual([2]);
    const after = (await db.selectFrom('jobs').select('updated_at').where('id', '=', job.id).executeTakeFirstOrThrow()).updated_at;
    expect(after).toBe(touchedAt);
  });

  it('keeps both spellings in a job that does not normalize', async () => {
    const { job } = await seedJob({ normalizeUpcEan: false });
    const m = await member();
    const csv = 'barcode,sku,note\n036000291452,S-1,\n0036000291452,S-2,\n';
    const res = await call(m, 'POST', `/api/console/jobs/${job.id}/mappings/import?dryRun=false`, csv, 'text/csv');
    expect(res.status).toBe(200);
    expect(await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute()).toHaveLength(2);
  });
});

describe('job mappings: promote to global', () => {
  it('adds when there is no conflict, skips equal SKUs, and stamps promoted_at', async () => {
    const { job } = await seedJob();
    const m = await member();
    const a = await admin();
    await addGlobal('7300', 'SAME');
    const ids: string[] = [];
    for (const [barcode, sku] of [['7300', 'SAME'], ['7301', 'NEW']] as const) {
      ids.push((await (await addJobMapping(m, job.id, { barcode, sku })).json<{ id: string }>()).id);
    }

    const res = await call(a, 'POST', `/api/console/jobs/${job.id}/mappings/promote`, { mappingIds: ids });
    expect(res.status).toBe(200);
    expect((await res.json<{ results: Array<{ outcome: string }> }>()).results.map((r) => r.outcome)).toEqual(['already_global', 'added']);

    const db = testDb();
    expect((await db.selectFrom('barcode_mappings').select('sku').where('barcode_norm', '=', '7301').executeTakeFirst())?.sku).toBe('NEW');
    const rows = await db.selectFrom('job_barcode_mappings').select(['id', 'promoted_at']).where('job_id', '=', job.id).execute();
    expect(rows.every((r) => r.promoted_at !== null)).toBe(true);
    // The job mapping itself stays, since it is still the job's source of truth.
    expect(rows).toHaveLength(2);
  });

  it('answers 409 with the conflicts and writes nothing, then honors keep/replace choices', async () => {
    const { job } = await seedJob();
    const m = await member();
    const a = await admin();
    await addGlobal('7310', 'GLOBAL-1');
    await addGlobal('7311', 'GLOBAL-2');
    const keepId = (await (await addJobMapping(m, job.id, { barcode: '7310', sku: 'JOB-1' })).json<{ id: string }>()).id;
    const replaceId = (await (await addJobMapping(m, job.id, { barcode: '7311', sku: 'JOB-2' })).json<{ id: string }>()).id;
    const freshId = (await (await addJobMapping(m, job.id, { barcode: '7312', sku: 'JOB-3' })).json<{ id: string }>()).id;
    const path = `/api/console/jobs/${job.id}/mappings/promote`;

    const conflict = await call(a, 'POST', path, { mappingIds: [keepId, replaceId, freshId] });
    expect(conflict.status).toBe(409);
    const body = await conflict.json<{ error: { code: string; details: { conflicts: Array<{ mappingId: string; jobSku: string; globalSku: string }> } } }>();
    expect(body.error.code).toBe('promote_conflict');
    expect(body.error.details.conflicts.map((c) => [c.mappingId, c.jobSku, c.globalSku]).sort()).toEqual(
      [[keepId, 'JOB-1', 'GLOBAL-1'], [replaceId, 'JOB-2', 'GLOBAL-2']].sort(),
    );
    expect(await testDb().selectFrom('barcode_mappings').select('id').where('barcode_norm', '=', '7312').executeTakeFirst()).toBeUndefined();

    // A resolution for only one of the two conflicts is still a 409.
    const partial = await call(a, 'POST', path, { mappingIds: [keepId, replaceId], conflictResolutions: { [keepId]: 'keep_global' } });
    expect(partial.status).toBe(409);

    const ok = await call(a, 'POST', path, {
      mappingIds: [keepId, replaceId, freshId],
      conflictResolutions: { [keepId]: 'keep_global', [replaceId]: 'replace_global' },
    });
    expect(ok.status).toBe(200);
    expect((await ok.json<{ results: Array<{ outcome: string }> }>()).results.map((r) => r.outcome).sort()).toEqual(['added', 'kept_global', 'replaced']);

    const db = testDb();
    const skuOf = async (norm: string) => (await db.selectFrom('barcode_mappings').select('sku').where('barcode_norm', '=', norm).executeTakeFirstOrThrow()).sku;
    expect(await skuOf('7310')).toBe('GLOBAL-1');
    expect(await skuOf('7311')).toBe('JOB-2');
    expect(await skuOf('7312')).toBe('JOB-3');
    const promoted = new Map((await db.selectFrom('job_barcode_mappings').select(['id', 'promoted_at']).where('job_id', '=', job.id).execute()).map((r) => [r.id, r.promoted_at]));
    expect(promoted.get(keepId)).toBeNull();
    expect(promoted.get(replaceId)).not.toBeNull();
    expect(promoted.get(freshId)).not.toBeNull();
  });

  it('404s for mappings that are not in this job', async () => {
    const one = await seedJob();
    const two = await seedJob();
    const m = await member();
    const id = (await (await addJobMapping(m, one.job.id, { barcode: '7320', sku: 'S' })).json<{ id: string }>()).id;
    expect((await call(await admin(), 'POST', `/api/console/jobs/${two.job.id}/mappings/promote`, { mappingIds: [id] })).status).toBe(404);
  });

  it('"also add to global" creates both, marks the job mapping promoted, and refuses a clash', async () => {
    const { job } = await seedJob();
    const a = await admin();
    const res = await addJobMapping(a, job.id, { barcode: '7330', sku: 'BOTH' , alsoGlobal: true });
    expect(res.status).toBe(201);
    const db = testDb();
    expect((await db.selectFrom('barcode_mappings').select('sku').where('barcode_norm', '=', '7330').executeTakeFirst())?.sku).toBe('BOTH');
    expect((await db.selectFrom('job_barcode_mappings').select('promoted_at').where('job_id', '=', job.id).executeTakeFirstOrThrow()).promoted_at).not.toBeNull();

    await addGlobal('7331', 'ELSEWHERE');
    const clash = await addJobMapping(a, job.id, { barcode: '7331', sku: 'DIFFERENT', alsoGlobal: true });
    expect(clash.status).toBe(409);
    expect((await clash.json<{ error: { code: string } }>()).error.code).toBe('global_mapping_exists');
  });
});

describe('job mappings: global page, settings, deletion, external API', () => {
  it('shows how many unfinished jobs override each global mapping', async () => {
    await addGlobal('7400', 'GLOBAL');
    const open = await seedJob({ name: 'open override' });
    const closed = await seedJob({ name: 'closed override' });
    const m = await member();
    await addJobMapping(m, open.job.id, { barcode: '7400', sku: 'J' });
    await addJobMapping(m, closed.job.id, { barcode: '7400', sku: 'J' });
    await call(m, 'POST', `/api/console/jobs/${closed.job.id}/close`);

    const list = await (await call(m, 'GET', '/api/console/mappings')).json<{ mappings: Array<{ barcodeNorm: string; overriddenByJobs: number }> }>();
    expect(list.mappings.find((x) => x.barcodeNorm === '7400')?.overriddenByJobs).toBe(1);

    const jobList = await (await call(m, 'GET', `/api/console/jobs/${open.job.id}/mappings`)).json<{ mappings: Array<{ overridesGlobal: Array<{ sku: string }> }> }>();
    expect(jobList.mappings[0]?.overridesGlobal.map((g) => g.sku)).toEqual(['GLOBAL']);
  });

  it('the settings prefix change lists clashing global and job mappings without deleting them', async () => {
    const { job } = await seedJob();
    await addGlobal('ZZ-1', 'G');
    await addJobMapping(await member(), job.id, { barcode: 'ZZ-2', sku: 'J' });
    const res = await call(await admin(), 'PUT', '/api/console/settings', { locationPrefix: 'ZZ-' });
    const body = await res.json<{ mappingsUsingPrefix: Array<{ barcodeNorm: string }>; jobMappingsUsingPrefix: Array<{ barcodeNorm: string; jobId: string }> }>();
    expect(body.mappingsUsingPrefix.map((x) => x.barcodeNorm)).toContain('ZZ-1');
    expect(body.jobMappingsUsingPrefix).toContainEqual(expect.objectContaining({ barcodeNorm: 'ZZ-2', jobId: job.id }));
    expect(await testDb().selectFrom('job_barcode_mappings').selectAll().where('barcode_norm', '=', 'ZZ-2').execute()).toHaveLength(1);
    await call(await admin(), 'PUT', '/api/console/settings', { locationPrefix: 'LOC-' });
  });

  it('deleting a job removes its job mappings', async () => {
    const { job } = await seedJob({ name: 'Doomed' });
    await addJobMapping(await member(), job.id, { barcode: '7500', sku: 'S' });
    const res = await call(await admin(), 'DELETE', `/api/console/jobs/${job.id}`, { confirmName: 'Doomed' });
    expect(res.status).toBe(200);
    expect(await testDb().selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).execute()).toHaveLength(0);
  });

  it('the external API exposes job mappings and the source of each summary barcode', async () => {
    await addGlobal('7600', 'EXT-G');
    const { job, token } = await seedJob({ name: 'External' });
    await addJobMapping(await member(), job.id, { barcode: '7601', sku: 'EXT-J', note: 'job note' });
    await scan(token, '7600');
    await scan(token, '7601');

    const jwk = inject('mockOidcPrivateJwk');
    const bearer = await new SignJWT({ typ: 'Bearer', ...roleClaims([env.API_READ_ROLES]) })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('external-system')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(await importJWK(jwk, 'RS256'));
    const get = (path: string) => SELF.fetch(`https://example.com/api/v1${path}`, { headers: { authorization: `Bearer ${bearer}` } });

    const mappings = await (await get(`/jobs/${job.id}/mappings`)).json<{ mappings: Array<{ barcodeNorm: string; sku: string; jobId: string }> }>();
    expect(mappings.mappings).toEqual([expect.objectContaining({ barcodeNorm: '7601', sku: 'EXT-J', jobId: job.id })]);

    const sum = await (await get(`/jobs/${job.id}/summary`)).json<SummaryBody>();
    const sources = Object.fromEntries(sum.lines.flatMap((l) => l.barcodes.map((b) => [b.barcode, b.source])));
    expect(sources).toEqual({ '7600': 'global_mapping', '7601': 'job_mapping' });

    const changes = await (await get('/changes?limit=1000')).json<{ changes: Array<{ entityType: string; jobId: string | null }> }>();
    expect(changes.changes.some((c) => c.entityType === 'job_mapping' && c.jobId === job.id)).toBe(true);
    expect((await get('/jobs/does-not-exist/mappings')).status).toBe(404);
  });
});

describe('malformed JSON in text-read bodies', () => {
  it('answers 400 invalid_request for a non-JSON DELETE body on a job mapping', async () => {
    const { job } = await seedJob();
    const session = await admin();
    const created = await addJobMapping(session, job.id, { barcode: '4710088410610', sku: 'SKU-DEL' });
    expect(created.status).toBe(201);
    const { id } = await created.json<{ id: string }>();
    const res = await call(session, 'DELETE', `/api/console/jobs/${job.id}/mappings/${id}`, '{not json');
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('invalid_request');
  });
});

describe('job mappings set from a scanner', () => {
  it('shows the console which scanner set each mapping', async () => {
    const { job, token } = await seedJob();
    await scan(token, '77777', 'device-abcdef123');
    const res = await SELF.fetch('https://example.com/api/scan/mappings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-abcdef123', barcode: '77777', sku: 'am-0255' }),
    });
    expect(res.status).toBe(201);
    expect((await call(await member(), 'POST', `/api/console/jobs/${job.id}/mappings`, { barcode: '88888', sku: 'WCP-1' })).status).toBe(201);

    const list = await call(await member(), 'GET', `/api/console/jobs/${job.id}/mappings`);
    const { mappings } = await list.json<{
      mappings: Array<{ barcodeNorm: string; createdByScanner: { deviceId: string; scannerName: string | null } | null }>;
    }>();
    const bySku = new Map(mappings.map((m) => [m.barcodeNorm, m.createdByScanner]));
    expect(bySku.get('77777')).toEqual({ deviceId: 'device-abcdef123', scannerName: 'Alice' });
    expect(bySku.get('88888')).toBeNull();
  });
});
