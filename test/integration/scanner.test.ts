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
