import { SELF, env } from 'cloudflare:test';
import { inject } from 'vitest';
import { describe, expect, it } from 'vitest';
import { importJWK, SignJWT } from 'jose';
import { seedJob, sessionFor, testDb } from './helpers';
import { roleClaims } from './roleClaims';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);
const admin = () => sessionFor('admin-sub', 'Admin Person', [env.ADMIN_ROLES]);

function headers(session: { cookieHeader: string; csrfToken: string }) {
  return { 'content-type': 'application/json', cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken };
}

const json = { 'content-type': 'application/json' };
const now = () => new Date().toISOString();

async function join(token: string, deviceId = 'dev-1') {
  const res = await SELF.fetch('https://example.com/api/scan/session', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token, deviceId, scannerName: deviceId }),
  });
  return res.json<Record<string, unknown>>();
}

interface EventResult {
  id: string;
  result: string;
  reason?: string;
  alreadyScanned?: boolean;
  skuTotal?: number | null;
  resolution?: { sku: string | null; name: string | null; unknownReason: string | null } | null;
}

async function send(token: string, events: Array<Record<string, unknown>>, deviceId = 'dev-1'): Promise<EventResult[]> {
  const res = await SELF.fetch('https://example.com/api/scan/events', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token, deviceId, events: events.map((e) => ({ id: crypto.randomUUID(), clientScannedAt: now(), ...e })) }),
  });
  expect(res.status).toBe(200);
  return (await res.json<{ results: EventResult[] }>()).results;
}

const scan = (barcode: string, extra: Record<string, unknown> = {}) => ({ kind: 'scan', barcode, ...extra });

async function consoleGet<T>(session: { cookieHeader: string }, path: string): Promise<T> {
  const res = await SELF.fetch(`https://example.com/api/console/${path}`, { headers: { cookie: session.cookieHeader } });
  expect(res.status).toBe(200);
  return res.json<T>();
}

interface Line {
  lineKey: string;
  lineType: string;
  location: string | null;
  quantity: number;
  sku: string | null;
  barcodes: Array<{ barcode: string }>;
}

describe('job creation and switches', () => {
  it('backfills a job inserted without the new columns as the Receiving count preset', async () => {
    const db = testDb();
    await env.DB.prepare(
      `INSERT INTO jobs (id, name, status, token_hash, token_enc, created_by_sub, created_by_name, created_at, updated_at)
       VALUES ('legacy', 'Legacy', 'open', 'h', 'e', 's', 'n', '2020-01-01', '2020-01-01')`,
    ).run();
    const row = await db.selectFrom('jobs').selectAll().where('id', '=', 'legacy').executeTakeFirstOrThrow();
    expect([row.sku_resolution, row.location_switching, row.duplicate_warning, row.quantity_input]).toEqual([1, 0, 0, 1]);
  });

  it('creates jobs with the defaults and with each preset', async () => {
    const session = await member();
    const create = async (switches: Record<string, boolean>) => {
      const res = await SELF.fetch('https://example.com/api/console/jobs', {
        method: 'POST',
        headers: headers(session),
        body: JSON.stringify({ name: 'J', ...switches }),
      });
      expect(res.status).toBe(201);
      const { job } = await res.json<{ job: Record<string, unknown> }>();
      return [job.skuResolution, job.locationSwitching, job.duplicateWarning, job.quantityInput];
    };
    expect(await create({})).toEqual([true, false, false, true]);
    expect(await create({ skuResolution: true, locationSwitching: true, duplicateWarning: false, quantityInput: true })).toEqual([true, true, false, true]);
    expect(await create({ skuResolution: false, locationSwitching: false, duplicateWarning: true, quantityInput: false })).toEqual([false, false, true, false]);
  });

  it('refuses location switching while the location prefix is empty', async () => {
    const setPrefix = (value: string) => testDb().updateTable('settings').set({ value }).where('key', '=', 'location_prefix').execute();
    await setPrefix('');
    const session = await member();
    // Storage is shared between tests, so put the default back whatever happens.
    const res = await SELF.fetch('https://example.com/api/console/jobs', {
      method: 'POST',
      headers: headers(session),
      body: JSON.stringify({ name: 'J', locationSwitching: true }),
    }).finally(() => setPrefix('LOC-'));
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('location_prefix_unset');
  });

  it('cannot patch the switches, but normalization stays patchable', async () => {
    const { job } = await seedJob();
    const session = await member();
    const res = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}`, {
      method: 'PATCH',
      headers: headers(session),
      body: JSON.stringify({ skuResolution: false, locationSwitching: true, duplicateWarning: true, quantityInput: false, normalizeUpcEan: true }),
    });
    expect(res.status).toBe(200);
    const { job: after } = await res.json<{ job: Record<string, unknown> }>();
    expect([after.skuResolution, after.locationSwitching, after.duplicateWarning, after.quantityInput]).toEqual([true, false, false, true]);
    expect(after.normalizeUpcEan).toBe(true);
  });

  it('reports switches and the location prefix to the scanner on session and state', async () => {
    const { token } = await seedJob({ locationSwitching: true, quantityInput: false });
    const session = await join(token);
    expect(session).toMatchObject({ skuResolution: true, locationSwitching: true, duplicateWarning: false, quantityInput: false, locationPrefix: 'LOC-' });
    const state = await (
      await SELF.fetch(`https://example.com/api/scan/state?token=${token}&deviceId=dev-1`)
    ).json<Record<string, unknown>>();
    expect(state).toMatchObject({ locationSwitching: true, quantityInput: false, locationPrefix: 'LOC-' });
  });
});

describe('location switching', () => {
  it('rejects a scan without a location, stores the location, and groups lines by location', async () => {
    const { job, token } = await seedJob({ locationSwitching: true });
    await join(token);
    const [missing, a1, a2, b1] = await send(token, [
      scan('111'),
      scan('111', { location: 'LOC-A01' }),
      scan('111', { location: 'LOC-A01', quantity: 2 }),
      scan('111', { location: 'LOC-B02' }),
    ]);
    expect(missing).toMatchObject({ result: 'rejected', reason: 'location_required' });
    expect(a1?.result).toBe('inserted');
    // skuTotal is the total of the location x line the scan landed in, not of the barcode overall.
    expect(a2?.skuTotal).toBe(3);
    expect(b1?.skuTotal).toBe(1);

    const stored = await testDb().selectFrom('scan_events').select('location').where('job_id', '=', job.id).execute();
    expect(stored.map((r) => r.location).sort()).toEqual(['LOC-A01', 'LOC-A01', 'LOC-B02']);

    const summary = await consoleGet<{ lines: Line[] }>(await member(), `jobs/${job.id}/summary`);
    expect(summary.lines.map((l) => [l.location, l.quantity])).toEqual([
      ['LOC-A01', 3],
      ['LOC-B02', 1],
    ]);
    expect(summary.lines[0]?.lineKey).toBe('loc:LOC-A01|unknown:111');
  });

  it('reports the location x SKU total from /mappings even when the location has stray whitespace', async () => {
    const { token } = await seedJob({ locationSwitching: true });
    await join(token);
    await send(token, [scan('MAPME', { location: 'LOC-A' }), scan('MAPME', { location: 'LOC-B' }), scan('MAPME', { location: 'LOC-B' })]);
    const res = await SELF.fetch('https://example.com/api/scan/mappings', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ token, deviceId: 'dev-1', barcode: 'MAPME', sku: 'SKU-M', location: ' LOC-B\u200B\n' }),
    });
    expect(res.status).toBe(201);
    expect((await res.json<{ skuTotal: number }>()).skuTotal).toBe(2);
  });

  it('ignores a sent location and stores NULL when the job does not switch locations', async () => {
    const { job, token } = await seedJob();
    await join(token);
    await send(token, [scan('222', { location: 'LOC-A01' })]);
    const row = await testDb().selectFrom('scan_events').select('location').where('job_id', '=', job.id).executeTakeFirstOrThrow();
    expect(row.location).toBeNull();
    const summary = await consoleGet<{ lines: Line[] }>(await member(), `jobs/${job.id}/summary`);
    expect(summary.lines[0]).toMatchObject({ location: null, lineKey: 'unknown:222' });
  });

  it('copies the location onto voids (void event and undo-last)', async () => {
    const { job, token } = await seedJob({ locationSwitching: true });
    await join(token);
    const scanId = crypto.randomUUID();
    const voidId = crypto.randomUUID();
    await send(token, [
      { id: scanId, ...scan('333', { location: 'LOC-C' }) },
      { id: voidId, kind: 'void', voidsEventId: scanId },
    ]);
    await send(token, [scan('444', { location: 'LOC-D' })]);
    const undo = await SELF.fetch('https://example.com/api/scan/undo-last', { method: 'POST', headers: json, body: JSON.stringify({ token, deviceId: 'dev-1' }) });
    expect(undo.status).toBe(200);
    const voids = await testDb().selectFrom('scan_events').select('location').where('job_id', '=', job.id).where('kind', '=', 'void').execute();
    expect(voids.map((v) => v.location).sort()).toEqual(['LOC-C', 'LOC-D']);
    const summary = await consoleGet<{ lines: Line[] }>(await member(), `jobs/${job.id}/summary`);
    expect(summary.lines).toHaveLength(0);
  });

  it('freezes location x line on close, and corrections need a location', async () => {
    const { job, token } = await seedJob({ locationSwitching: true });
    await join(token);
    await send(token, [scan('555', { location: 'LOC-A' }), scan('555', { location: 'LOC-B' })]);
    const m = await member();
    const close = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/close`, { method: 'POST', headers: headers(m) });
    expect(close.status).toBe(200);

    const frozen = await testDb().selectFrom('job_result_lines').select(['line_key', 'location', 'quantity']).where('job_id', '=', job.id).orderBy('line_key').execute();
    expect(frozen).toEqual([
      { line_key: 'loc:LOC-A|unknown:555', location: 'LOC-A', quantity: 1 },
      { line_key: 'loc:LOC-B|unknown:555', location: 'LOC-B', quantity: 1 },
    ]);

    const a = await admin();
    const correct = (extra: Record<string, unknown>) =>
      SELF.fetch(`https://example.com/api/console/jobs/${job.id}/corrections`, {
        method: 'POST',
        headers: headers(a),
        body: JSON.stringify({ kind: 'correction', barcode: '555', quantity: 4, reason: 'recount', ...extra }),
      });
    const without = await correct({});
    expect(without.status).toBe(400);
    expect((await without.json<{ error: { code: string } }>()).error.code).toBe('location_required');
    expect((await correct({ location: 'LOC-B' })).status).toBe(200);

    const refrozen = await consoleGet<{ lines: Line[]; frozen: boolean }>(m, `jobs/${job.id}/summary`);
    expect(refrozen.frozen).toBe(true);
    expect(refrozen.lines.map((l) => [l.location, l.quantity])).toEqual([
      ['LOC-A', 1],
      ['LOC-B', 5],
    ]);
  });

  it('adds a location column to both CSV exports', async () => {
    const { job, token } = await seedJob({ locationSwitching: true });
    await join(token);
    await send(token, [scan('666', { location: 'LOC-Z' })]);
    const m = await member();
    const summary = await (await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/export/summary.csv`, { headers: { cookie: m.cookieHeader } })).text();
    const events = await (await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/export/events.csv`, { headers: { cookie: m.cookieHeader } })).text();
    const summaryRows = summary.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(summaryRows[0]).toBe('line_type,sku,name,quantity,barcodes,location,converted_codes,multipliers');
    expect(summaryRows[1]?.endsWith(',LOC-Z,666,1')).toBe(true);
    const eventRows = events.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(eventRows[0]?.endsWith(',late_decision,location,converted_code,rule_id,multiplier,effective_quantity,warnings')).toBe(true);
    expect(eventRows[1]?.includes(',LOC-Z,666,,1,')).toBe(true);
  });
});

describe('SKU resolution off', () => {
  it('counts one line per barcode, never reports unknown, and freezes barcode lines', async () => {
    const { job, token } = await seedJob({ skuResolution: false, quantityInput: false });
    await join(token);
    // A global mapping and a SKU reference exist, but must not be consulted.
    await testDb().insertInto('sku_refs').values({ sku: 'RCPT-1', name: 'Named', imported_at: now() }).execute();
    const results = await send(token, [scan('RCPT-1'), scan('RCPT-2'), scan('RCPT-2')]);
    expect(results[0]).toMatchObject({ result: 'inserted', skuTotal: 1, resolution: { sku: null, name: null, unknownReason: null } });
    expect(results[2]?.skuTotal).toBe(2);

    const m = await member();
    const summary = await consoleGet<{ lines: Line[]; unknowns: Line[] }>(m, `jobs/${job.id}/summary`);
    expect(summary.lines.map((l) => [l.lineKey, l.lineType, l.sku, l.quantity])).toEqual([
      ['barcode:RCPT-1', 'barcode', null, 1],
      ['barcode:RCPT-2', 'barcode', null, 2],
    ]);
    expect(summary.unknowns).toHaveLength(0);

    const list = await consoleGet<{ jobs: Array<{ id: string; unknownCount: number; totalUnits: number }> }>(m, 'jobs');
    expect(list.jobs.find((j) => j.id === job.id)).toMatchObject({ unknownCount: 0, totalUnits: 3 });

    await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/close`, { method: 'POST', headers: headers(m) });
    const frozen = await testDb().selectFrom('job_result_lines').select(['line_type', 'sku', 'location']).where('job_id', '=', job.id).execute();
    expect(frozen.every((r) => r.line_type === 'barcode' && r.sku === null && r.location === null)).toBe(true);
  });

  it('answers 409 sku_resolution_off from every mapping write endpoint', async () => {
    const { job, token } = await seedJob({ skuResolution: false });
    await join(token);
    const m = await member();
    const a = await admin();
    const base = `https://example.com/api/console/jobs/${job.id}/mappings`;
    const calls: Array<[string, RequestInit]> = [
      [base, { method: 'POST', headers: headers(m), body: JSON.stringify({ barcode: '123', sku: 'S' }) }],
      [`${base}/import?dryRun=true`, { method: 'POST', headers: headers(m), body: 'barcode,sku\n123,S' }],
      [`${base}/promote`, { method: 'POST', headers: headers(a), body: JSON.stringify({ mappingIds: ['x'] }) }],
      [`${base}/some-id`, { method: 'PATCH', headers: headers(m), body: JSON.stringify({ sku: 'S' }) }],
      [`${base}/some-id`, { method: 'DELETE', headers: headers(m) }],
    ];
    for (const [url, init] of calls) {
      const res = await SELF.fetch(url, init);
      expect(res.status, url).toBe(409);
      expect((await res.json<{ error: { code: string } }>()).error.code).toBe('sku_resolution_off');
    }
    const list = await SELF.fetch(base, { headers: { cookie: m.cookieHeader } });
    expect(list.status).toBe(200);

    await send(token, [scan('123')]);
    const res = await SELF.fetch('https://example.com/api/scan/mappings', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ token, deviceId: 'dev-1', barcode: '123', sku: 'S' }),
    });
    expect(res.status).toBe(409);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('sku_resolution_off');
  });
});

describe('quantity input off', () => {
  it('rejects quantities other than 1 and Edit qty groups, but allows admin corrections of any amount', async () => {
    const { job, token } = await seedJob({ quantityInput: false });
    await join(token);
    const original = crypto.randomUUID();
    await send(token, [{ id: original, ...scan('777') }]);

    const [one, many] = await send(token, [scan('777', { quantity: 1 }), scan('777', { quantity: 3 })]);
    expect(one?.result).toBe('inserted');
    expect(many).toMatchObject({ result: 'rejected', reason: 'invalid_quantity' });

    const groupId = crypto.randomUUID();
    const group = await send(token, [
      { kind: 'void', voidsEventId: original, groupId },
      { ...scan('777'), groupId },
    ]);
    expect(group.map((r) => [r.result, r.reason])).toEqual([
      ['rejected', 'quantity_input_off'],
      ['rejected', 'quantity_input_off'],
    ]);

    const m = await member();
    await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/close`, { method: 'POST', headers: headers(m) });
    const correction = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/corrections`, {
      method: 'POST',
      headers: headers(await admin()),
      body: JSON.stringify({ kind: 'correction', barcode: '777', quantity: -2, reason: 'fix' }),
    });
    expect(correction.status).toBe(200);
  });
});

describe('duplicate warning', () => {
  it('flags a barcode already scanned by any device or location, but still records it', async () => {
    const { job, token } = await seedJob({ duplicateWarning: true, quantityInput: false });
    await join(token, 'dev-1');
    await join(token, 'dev-2');
    const [first] = await send(token, [scan('888')], 'dev-1');
    expect(first?.alreadyScanned).toBe(false);
    const [other, dupe] = await send(token, [scan('999'), scan('888')], 'dev-2');
    expect(other?.alreadyScanned).toBe(false);
    expect(dupe).toMatchObject({ result: 'inserted', alreadyScanned: true });

    const stored = await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute();
    expect(stored).toHaveLength(3);

    // Same request: the later one is flagged, the earlier is not.
    const [a, b] = await send(token, [scan('abc'), scan('abc')]);
    expect([a?.alreadyScanned, b?.alreadyScanned]).toEqual([false, true]);
  });

  it('does not flag after an undo, and never when the switch is off', async () => {
    const { token } = await seedJob({ duplicateWarning: true });
    await join(token);
    const id = crypto.randomUUID();
    await send(token, [{ id, ...scan('111') }]);
    await send(token, [{ kind: 'void', voidsEventId: id }]);
    const [again] = await send(token, [scan('111')]);
    expect(again?.alreadyScanned).toBe(false);

    const off = await seedJob();
    await join(off.token);
    await send(off.token, [scan('222')]);
    const [second] = await send(off.token, [scan('222')]);
    expect(second?.alreadyScanned).toBe(false);
  });

  it('does not flag an Edit qty replacement', async () => {
    const { token } = await seedJob({ duplicateWarning: true });
    await join(token);
    const original = crypto.randomUUID();
    await send(token, [{ id: original, ...scan('edit-me') }]);
    const groupId = crypto.randomUUID();
    const results = await send(token, [
      { kind: 'void', voidsEventId: original, groupId },
      { ...scan('edit-me', { quantity: 5 }), groupId },
    ]);
    expect(results[1]).toMatchObject({ result: 'inserted', alreadyScanned: false });
  });
});

describe('external API', () => {
  async function mintToken() {
    const jwk = inject('mockOidcPrivateJwk');
    const key = await importJWK(jwk, 'RS256');
    return new SignJWT({ typ: 'Bearer', ...roleClaims([env.API_READ_ROLES]) })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(env.OIDC_ISSUER)
      .setAudience(env.OIDC_AUDIENCE)
      .setSubject('external-system')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
  }

  it('exposes the switches on jobs, and location / barcode lines on the summary', async () => {
    const { job, token } = await seedJob({ skuResolution: false, locationSwitching: true, duplicateWarning: true, quantityInput: false });
    await join(token);
    await send(token, [scan('EXT-1', { location: 'LOC-E' })]);
    const auth = { authorization: `Bearer ${await mintToken()}` };

    const got = await (await SELF.fetch(`https://example.com/api/v1/jobs/${job.id}`, { headers: auth })).json<{ job: Record<string, unknown> }>();
    expect(got.job).toMatchObject({ skuResolution: false, locationSwitching: true, duplicateWarning: true, quantityInput: false });

    const summary = await (await SELF.fetch(`https://example.com/api/v1/jobs/${job.id}/summary`, { headers: auth })).json<{ lines: Line[] }>();
    expect(summary.lines).toHaveLength(1);
    expect(summary.lines[0]).toMatchObject({ lineType: 'barcode', location: 'LOC-E', sku: null, quantity: 1 });

    const events = await (await SELF.fetch(`https://example.com/api/v1/jobs/${job.id}/events`, { headers: auth })).json<{ events: Array<{ location: string | null }> }>();
    expect(events.events[0]?.location).toBe('LOC-E');
  });
});
