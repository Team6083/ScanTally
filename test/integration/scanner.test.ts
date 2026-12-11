import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedJob, testDb } from './helpers';

describe('scanner API', () => {
  it('joins a job via /api/scan/session', async () => {
    const { job, token } = await seedJob({ name: 'Warehouse A' });

    const res = await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });

    expect(res.status).toBe(200);
    const body = await res.json<{ jobId: string; status: string }>();
    expect(body.jobId).toBe(job.id);
    expect(body.status).toBe('open');
  });

  it('rejects an invalid token', async () => {
    const res = await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'not-a-real-token', deviceId: 'device-1', scannerName: 'Alice' }),
    });
    expect(res.status).toBe(404);
  });

  it('inserts scan events idempotently and resolves unknown barcodes', async () => {
    const { token } = await seedJob();
    await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });

    const eventId = crypto.randomUUID();
    const postEvent = () =>
      SELF.fetch('https://example.com/api/scan/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          deviceId: 'device-1',
          events: [{ id: eventId, kind: 'scan', barcode: '4710088410610', clientScannedAt: new Date().toISOString() }],
        }),
      });

    const first = await postEvent();
    const firstBody = await first.json<{ results: Array<{ result: string; resolution: { unknownReason: string | null } }> }>();
    expect(firstBody.results[0]?.result).toBe('inserted');
    expect(firstBody.results[0]?.resolution?.unknownReason).toBe('unmapped');

    const second = await postEvent();
    const secondBody = await second.json<{ results: Array<{ result: string }> }>();
    expect(secondBody.results[0]?.result).toBe('duplicate');
  });

  it('rejects a batch over the 64KB body limit', async () => {
    const { token } = await seedJob();
    // clientScannedAt has no length cap in the schema; pad it to push the whole batch over 64KB.
    const events = Array.from({ length: 50 }, () => ({
      id: crypto.randomUUID(),
      kind: 'scan' as const,
      barcode: '4710088410610',
      clientScannedAt: new Date().toISOString() + 'x'.repeat(2000),
    }));
    const res = await SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', events }),
    });
    expect(res.status).toBe(413);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('payload_too_large');
  });

  it('answers 400 invalid_request, not 500, for a /events body that is not JSON', async () => {
    const res = await SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('invalid_request');
  });

  it('flags events as late while the job is paused', async () => {
    const { token, job } = await seedJob();
    const db = (await import('./helpers')).testDb();
    await db.updateTable('jobs').set({ status: 'paused' }).where('id', '=', job.id).execute();

    const res = await SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        deviceId: 'device-1',
        events: [{ id: crypto.randomUUID(), kind: 'scan', barcode: '123456', clientScannedAt: new Date().toISOString() }],
      }),
    });
    const body = await res.json<{ results: Array<{ late: boolean }> }>();
    expect(body.results[0]?.late).toBe(true);
  });

  it('rejects requests from a revoked device', async () => {
    const { token, job } = await seedJob();
    await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });

    const db = (await import('./helpers')).testDb();
    await db
      .updateTable('job_devices')
      .set({ revoked_at: new Date().toISOString() })
      .where('job_id', '=', job.id)
      .where('device_id', '=', 'device-1')
      .execute();

    const res = await SELF.fetch(`https://example.com/api/scan/state?token=${token}&deviceId=device-1`);
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('device_revoked');
  });
});

describe('grouped events (Edit qty)', () => {
  const post = (token: string, events: unknown[]) =>
    SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', events }),
    });
  const join = (token: string) =>
    SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });
  type Results = { results: Array<{ id: string; result: string; reason?: string }> };
  const now = () => new Date().toISOString();

  it('inserts a void + new scan together and stores the groupId', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const scanId = crypto.randomUUID();
    await post(token, [{ id: scanId, kind: 'scan', barcode: '4710088410610', quantity: 2, clientScannedAt: now() }]);

    const groupId = crypto.randomUUID();
    const voidId = crypto.randomUUID();
    const newId = crypto.randomUUID();
    const res = await post(token, [
      { id: voidId, kind: 'void', voidsEventId: scanId, groupId, clientScannedAt: now() },
      { id: newId, kind: 'scan', barcode: '4710088410610', quantity: 5, groupId, clientScannedAt: now() },
    ]);
    expect(res.status).toBe(200);
    expect((await res.json<Results>()).results.map((r) => r.result)).toEqual(['inserted', 'inserted']);

    const rows = await testDb().selectFrom('scan_events').select(['id', 'group_id']).where('job_id', '=', job.id).where('group_id', '=', groupId).execute();
    expect(rows.map((r) => r.id).sort()).toEqual([voidId, newId].sort());
  });

  it('accepts a void whose target scan is earlier in the same request', async () => {
    const { token } = await seedJob();
    await join(token);
    const scanId = crypto.randomUUID();
    const groupId = crypto.randomUUID();
    const res = await post(token, [
      { id: scanId, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'void', voidsEventId: scanId, groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', quantity: 3, groupId, clientScannedAt: now() },
    ]);
    expect((await res.json<Results>()).results.map((r) => r.result)).toEqual(['inserted', 'inserted', 'inserted']);
  });

  it('rejects the whole group when one member is rejected', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const groupId = crypto.randomUUID();
    const voidId = crypto.randomUUID();
    const newId = crypto.randomUUID();
    const res = await post(token, [
      { id: voidId, kind: 'void', voidsEventId: crypto.randomUUID(), groupId, clientScannedAt: now() },
      { id: newId, kind: 'scan', barcode: '4710088410610', quantity: 4, groupId, clientScannedAt: now() },
    ]);
    const body = await res.json<Results>();
    expect(body.results.map((r) => r.result)).toEqual(['rejected', 'rejected']);
    expect(body.results[0]?.reason).toBe('void_target_not_found');
    expect(body.results[1]?.reason).toBe('group_rejected');

    const count = await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute();
    expect(count).toHaveLength(0);
  });

  it('returns 400 when a group is split across requests', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const res = await post(token, [
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId: crypto.randomUUID(), clientScannedAt: now() },
    ]);
    expect(res.status).toBe(400);
    expect((await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute())).toHaveLength(0);
  });

  it('reports a re-sent group as duplicate', async () => {
    const { token } = await seedJob();
    await join(token);
    const scanId = crypto.randomUUID();
    await post(token, [{ id: scanId, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() }]);
    const groupId = crypto.randomUUID();
    const events = [
      { id: crypto.randomUUID(), kind: 'void', voidsEventId: scanId, groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', quantity: 5, groupId, clientScannedAt: now() },
    ];
    await post(token, events);
    const again = await post(token, events);
    expect((await again.json<Results>()).results.map((r) => r.result)).toEqual(['duplicate', 'duplicate']);
  });

  it('drops a void whose in-request target was lost to a rejected earlier group', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const e1 = crypto.randomUUID(); // never stored
    const s2 = crypto.randomUUID();
    const s3 = crypto.randomUUID();
    const v2 = crypto.randomUUID();
    const v3 = crypto.randomUUID();
    const ga = crypto.randomUUID();
    const gb = crypto.randomUUID();
    const res = await post(token, [
      { id: v2, kind: 'void', voidsEventId: e1, groupId: ga, clientScannedAt: now() },
      { id: s2, kind: 'scan', barcode: '4710088410610', quantity: 2, groupId: ga, clientScannedAt: now() },
      { id: v3, kind: 'void', voidsEventId: s2, groupId: gb, clientScannedAt: now() },
      { id: s3, kind: 'scan', barcode: '4710088410610', quantity: 3, groupId: gb, clientScannedAt: now() },
    ]);
    const body = await res.json<Results>();
    expect(body.results.map((r) => r.result)).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
    expect(body.results.map((r) => r.reason)).toEqual(['void_target_not_found', 'group_rejected', 'void_target_not_found', 'group_rejected']);
    expect(await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute()).toHaveLength(0);
  });

  it('rejects a group that partly overlaps stored events instead of half-inserting it', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const scanId = crypto.randomUUID();
    await post(token, [{ id: scanId, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() }]);
    const groupId = crypto.randomUUID();
    const voidId = crypto.randomUUID();
    // Reuses the stored scan's id as the group's replacement scan, but the void id is new.
    const res = await post(token, [
      { id: voidId, kind: 'void', voidsEventId: scanId, groupId, clientScannedAt: now() },
      { id: scanId, kind: 'scan', barcode: '4710088410610', quantity: 5, groupId, clientScannedAt: now() },
    ]);
    const body = await res.json<Results>();
    expect(body.results.map((r) => r.result)).toEqual(['rejected', 'rejected']);
    expect(body.results.map((r) => r.reason)).toEqual(['group_id_conflict', 'group_id_conflict']);
    const rows = await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute();
    expect(rows.map((r) => r.id)).toEqual([scanId]);
  });

  it('returns 400 for a group that is not exactly one void and one scan', async () => {
    const { token } = await seedJob();
    await join(token);
    const groupId = crypto.randomUUID();
    const res = await post(token, [
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
    ]);
    expect(res.status).toBe(400);
    const three = await post(token, [
      { id: crypto.randomUUID(), kind: 'void', voidsEventId: crypto.randomUUID(), groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
    ]);
    expect(three.status).toBe(400);
  });

  it('returns 400 for duplicate event ids within one request', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const id = crypto.randomUUID();
    const groupId = crypto.randomUUID();
    const dupInGroup = await post(token, [
      { id, kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
      { id, kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
    ]);
    expect(dupInGroup.status).toBe(400);
    const plain = await post(token, [
      { id, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() },
      { id, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() },
    ]);
    expect(plain.status).toBe(400);
    expect(await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute()).toHaveLength(0);
  });

  it('flags a group sent to a paused job as late, still inserting both members', async () => {
    const { token, job } = await seedJob();
    await join(token);
    const scanId = crypto.randomUUID();
    await post(token, [{ id: scanId, kind: 'scan', barcode: '4710088410610', clientScannedAt: now() }]);
    await testDb().updateTable('jobs').set({ status: 'paused' }).where('id', '=', job.id).execute();
    const groupId = crypto.randomUUID();
    const res = await post(token, [
      { id: crypto.randomUUID(), kind: 'void', voidsEventId: scanId, groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', quantity: 5, groupId, clientScannedAt: now() },
    ]);
    const body = await res.json<{ results: Array<{ result: string; late: boolean }> }>();
    expect(body.results.map((r) => [r.result, r.late])).toEqual([['inserted', true], ['inserted', true]]);
  });

  it('rejects a group from a revoked device with 403 and stores nothing', async () => {
    const { token, job } = await seedJob();
    await join(token);
    await testDb()
      .updateTable('job_devices')
      .set({ revoked_at: now() })
      .where('job_id', '=', job.id)
      .where('device_id', '=', 'device-1')
      .execute();
    const groupId = crypto.randomUUID();
    const res = await post(token, [
      { id: crypto.randomUUID(), kind: 'void', voidsEventId: crypto.randomUUID(), groupId, clientScannedAt: now() },
      { id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', groupId, clientScannedAt: now() },
    ]);
    expect(res.status).toBe(403);
    expect(await testDb().selectFrom('scan_events').select('id').where('job_id', '=', job.id).execute()).toHaveLength(0);
  });
});

describe('scanner token is never logged', () => {
  beforeEach(() => {
    // no-op placeholder to keep this suite grouped; log capture happens via console override below
  });

  it('does not include the raw token in request logs', async () => {
    const { token } = await seedJob();
    const logs: string[] = [];
    const original = console.log;
    console.log = (msg: unknown) => {
      logs.push(String(msg));
    };
    try {
      await SELF.fetch(`https://example.com/api/scan/state?token=${token}&deviceId=device-1`);
    } finally {
      console.log = original;
    }
    expect(logs.some((l) => l.includes(token))).toBe(false);
  });
});

describe('scanner SKU entry (/api/scan/mappings)', () => {
  const post = (path: string, body: unknown) =>
    SELF.fetch(`https://example.com/api/scan/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  async function joinedJob() {
    const seeded = await seedJob();
    await post('session', { token: seeded.token, deviceId: 'device-1', scannerName: 'Alice' });
    return seeded;
  }

  const scanOn = (token: string, barcode: string, deviceId = 'device-1') =>
    post('events', {
      token,
      deviceId,
      events: [{ id: crypto.randomUUID(), kind: 'scan', barcode, clientScannedAt: new Date().toISOString() }],
    });

  it('maps an unknown barcode to the typed SKU for this job only', async () => {
    const { job, token } = await joinedJob();
    await post('events', {
      token,
      deviceId: 'device-1',
      events: [{ id: crypto.randomUUID(), kind: 'scan', barcode: '0712345678904', quantity: 3, clientScannedAt: new Date().toISOString() }],
    });

    const res = await post('mappings', { token, deviceId: 'device-1', barcode: '0712345678904', sku: ' WCP-1838 ' });
    expect(res.status).toBe(201);
    const body = await res.json<{ sku: string; resolution: { sku: string; source: string } | null; skuTotal: number | null }>();
    expect(body.sku).toBe('WCP-1838');
    expect(body.resolution?.sku).toBe('WCP-1838');
    expect(body.resolution?.source).toBe('job_mapping');
    expect(body.skuTotal).toBe(3);

    const db = testDb();
    const mapping = await db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', job.id).executeTakeFirstOrThrow();
    expect(mapping.sku).toBe('WCP-1838');
    expect(mapping.created_by_sub).toBe('scanner:device-1');
    expect(mapping.note).toBeNull();
    expect(await db.selectFrom('barcode_mappings').selectAll().where('barcode_norm', '=', '0712345678904').execute()).toHaveLength(0);
    const log = await db.selectFrom('change_log').selectAll().where('entity_id', '=', mapping.id).execute();
    expect(log.map((l) => [l.change, l.actor])).toEqual([['created', 'scanner:device-1']]);
  });

  it('refuses a second mapping for the same barcode and says what it maps to', async () => {
    const { token } = await joinedJob();
    await scanOn(token, '12345');
    expect((await post('mappings', { token, deviceId: 'device-1', barcode: '12345', sku: 'am-0255' })).status).toBe(201);
    const res = await post('mappings', { token, deviceId: 'device-1', barcode: '12345', sku: 'am-9999' });
    expect(res.status).toBe(409);
    const body = await res.json<{ error: { code: string; details?: { sku?: string } } }>();
    expect(body.error.code).toBe('duplicate_mapping');
    expect(body.error.details?.sku).toBe('am-0255');
  });

  it('only accepts a device that has joined, and only while the job is open', async () => {
    const { job, token } = await joinedJob();
    await scanOn(token, '12345');
    const stranger = await post('mappings', { token, deviceId: 'device-2', barcode: '12345', sku: 'WCP-1' });
    expect(stranger.status).toBe(403);

    await testDb().updateTable('jobs').set({ status: 'paused' }).where('id', '=', job.id).execute();
    const paused = await post('mappings', { token, deviceId: 'device-1', barcode: '12345', sku: 'WCP-1' });
    expect(paused.status).toBe(409);
    expect((await paused.json<{ error: { code: string } }>()).error.code).toBe('job_not_open');
  });

  it('only maps barcodes this device scanned itself', async () => {
    const { token } = await joinedJob();
    await post('session', { token, deviceId: 'device-2', scannerName: 'Bob' });
    await scanOn(token, '55555', 'device-2');

    const notMine = await post('mappings', { token, deviceId: 'device-1', barcode: '55555', sku: 'WCP-1' });
    expect(notMine.status).toBe(403);
    expect((await notMine.json<{ error: { code: string } }>()).error.code).toBe('not_scanned_by_device');
    const neverScanned = await post('mappings', { token, deviceId: 'device-1', barcode: '66666', sku: 'WCP-1' });
    expect(neverScanned.status).toBe(403);

    expect((await post('mappings', { token, deviceId: 'device-2', barcode: '55555', sku: 'WCP-1' })).status).toBe(201);
  });

  it('never overrides a barcode the job already resolves', async () => {
    const { token } = await joinedJob();
    await testDb()
      .insertInto('barcode_mappings')
      .values({
        id: crypto.randomUUID(),
        barcode_norm: '4711111111111',
        barcode_ean: '4711111111111',
        sku: 'GLOBAL-1',
        note: null,
        created_by_sub: 'admin',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .execute();
    await scanOn(token, '4711111111111');
    const res = await post('mappings', { token, deviceId: 'device-1', barcode: '4711111111111', sku: 'OTHER-1' });
    expect(res.status).toBe(409);
    const body = await res.json<{ error: { code: string; details?: { sku?: string } } }>();
    expect(body.error.code).toBe('already_known');
    expect(body.error.details?.sku).toBe('GLOBAL-1');
  });

  it('does not count a scan the device undid', async () => {
    const { token } = await joinedJob();
    const scanId = crypto.randomUUID();
    await post('events', {
      token,
      deviceId: 'device-1',
      events: [
        { id: scanId, kind: 'scan', barcode: '24680', clientScannedAt: new Date().toISOString() },
        { id: crypto.randomUUID(), kind: 'void', voidsEventId: scanId, clientScannedAt: new Date().toISOString() },
      ],
    });
    const res = await post('mappings', { token, deviceId: 'device-1', barcode: '24680', sku: 'WCP-1' });
    expect(res.status).toBe(403);
  });

  it('in a UPC/EAN job, treats the UPC-A and EAN-13 spellings as one barcode', async () => {
    const seeded = await seedJob({ normalizeUpcEan: true });
    const { token } = seeded;
    await post('session', { token, deviceId: 'device-1', scannerName: 'Alice' });
    await post('session', { token, deviceId: 'device-2', scannerName: 'Bob' });
    await scanOn(token, '036000291452', 'device-1');
    await scanOn(token, '0036000291452', 'device-2');

    const first = await post('mappings', { token, deviceId: 'device-1', barcode: '036000291452', sku: 'WCP-1' });
    expect(first.status).toBe(201);
    expect((await first.json<{ resolution: { sku: string } | null }>()).resolution?.sku).toBe('WCP-1');

    const second = await post('mappings', { token, deviceId: 'device-2', barcode: '0036000291452', sku: 'am-5' });
    expect(second.status).toBe(409);
    const body = await second.json<{ error: { code: string; details?: { sku?: string } } }>();
    expect(body.error.code).toBe('duplicate_mapping');
    expect(body.error.details?.sku).toBe('WCP-1');
  });

  it('in a non-normalizing job, maps the UPC-A and EAN-13 spellings separately', async () => {
    const { token } = await seedJob({ normalizeUpcEan: false });
    await post('session', { token, deviceId: 'device-1', scannerName: 'Alice' });
    await scanOn(token, '036000291452', 'device-1');
    await scanOn(token, '0036000291452', 'device-1');
    expect((await post('mappings', { token, deviceId: 'device-1', barcode: '036000291452', sku: 'WCP-1' })).status).toBe(201);
    expect((await post('mappings', { token, deviceId: 'device-1', barcode: '0036000291452', sku: 'WCP-2' })).status).toBe(201);
  });

  it('in a UPC/EAN job, concurrent saves of both spellings leave exactly one mapping and one log row', async () => {
    const seeded = await seedJob({ normalizeUpcEan: true });
    const { token } = seeded;
    await post('session', { token, deviceId: 'device-1', scannerName: 'Alice' });
    await post('session', { token, deviceId: 'device-2', scannerName: 'Bob' });
    await scanOn(token, '036000291452', 'device-1');
    await scanOn(token, '0036000291452', 'device-2');

    const [a, b] = await Promise.all([
      post('mappings', { token, deviceId: 'device-1', barcode: '036000291452', sku: 'WCP-1' }),
      post('mappings', { token, deviceId: 'device-2', barcode: '0036000291452', sku: 'am-5' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect((await loser.json<{ error: { code: string } }>()).error.code).toBe('duplicate_mapping');

    const db = testDb();
    const rows = await db.selectFrom('job_barcode_mappings').selectAll().where('job_id', '=', seeded.job.id).execute();
    expect(rows).toHaveLength(1);
    const log = await db.selectFrom('change_log').selectAll().where('job_id', '=', seeded.job.id).where('entity_type', '=', 'job_mapping').execute();
    expect(log).toHaveLength(1);
  });

  it('refuses a revoked device', async () => {
    const { job, token } = await joinedJob();
    await scanOn(token, '13579');
    await testDb().updateTable('job_devices').set({ revoked_at: new Date().toISOString() }).where('job_id', '=', job.id).execute();
    const res = await post('mappings', { token, deviceId: 'device-1', barcode: '13579', sku: 'WCP-1' });
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('device_revoked');
  });

  it('validates the body', async () => {
    const { token } = await joinedJob();
    expect((await post('mappings', { token, deviceId: 'device-1', barcode: '12345', sku: '   ' })).status).toBe(400);
    expect((await post('mappings', { token, deviceId: 'device-1', barcode: '12345', sku: 'x'.repeat(101) })).status).toBe(400);
    expect((await post('mappings', { token: 'bogus', deviceId: 'device-1', barcode: '12345', sku: 'WCP-1' })).status).toBe(404);
  });
});
