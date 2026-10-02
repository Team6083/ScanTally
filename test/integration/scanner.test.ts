import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedJob } from './helpers';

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
    expect(res.status).toBe(400);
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
