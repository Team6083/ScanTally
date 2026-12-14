import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { seedJob, sessionFor, testDb } from './helpers';

const member = () => sessionFor('member-sub', 'Member Person', [env.ALLOWED_ROLES]);
const admin = () => sessionFor('admin-sub', 'Admin Person', [env.ADMIN_ROLES]);

function headers(session: { cookieHeader: string; csrfToken: string }, includeCsrf = true) {
  const h: Record<string, string> = { 'content-type': 'application/json', cookie: session.cookieHeader };
  if (includeCsrf) h['x-csrf-token'] = session.csrfToken;
  return h;
}

describe('console API', () => {
  it('rejects /me without a session', async () => {
    const res = await SELF.fetch('https://example.com/api/console/me');
    expect(res.status).toBe(401);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('unauthenticated');
  });

  it('answers a body that fails validation with invalid_request and details.fields', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/jobs', {
      method: 'POST',
      headers: headers(session),
      body: JSON.stringify({ name: '' }),
    });
    expect(res.status).toBe(400);
    const body = await res.json<{ error: { code: string; message: string; details: { fields: Array<{ field: string; message: string }> } } }>();
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.details.fields.map((f) => f.field)).toContain('name');
  });

  it('answers a body that is not JSON with invalid_request', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/jobs', { method: 'POST', headers: headers(session), body: '{nope' });
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('invalid_request');
  });

  it('returns the session on /me', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/me', { headers: { cookie: session.cookieHeader } });
    expect(res.status).toBe(200);
    const body = await res.json<{ sub: string; roles: string[] }>();
    expect(body.sub).toBe('member-sub');
    expect(body.roles).toContain(env.ALLOWED_ROLES);
  });

  it('rejects a state-changing call without the CSRF header', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/jobs', {
      method: 'POST',
      headers: headers(session, false),
      body: JSON.stringify({ name: 'No CSRF' }),
    });
    expect(res.status).toBe(403);
  });

  it('member can create a job and it comes back open with a join URL', async () => {
    const session = await member();
    const res = await SELF.fetch('https://example.com/api/console/jobs', {
      method: 'POST',
      headers: headers(session),
      body: JSON.stringify({ name: 'Console-created job', normalizeUpcEan: true }),
    });
    expect(res.status).toBe(201);
    const body = await res.json<{ job: { status: string; normalizeUpcEan: boolean }; joinUrl: string }>();
    expect(body.job.status).toBe('open');
    expect(body.job.normalizeUpcEan).toBe(true);
    expect(body.joinUrl).toContain('/s/');
  });

  it('invalid status transitions return 409 invalid_transition', async () => {
    const { job } = await seedJob();
    const session = await member();
    const res = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/resume`, {
      method: 'POST',
      headers: headers(session),
    });
    expect(res.status).toBe(409);
    const body = await res.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('invalid_transition');
  });

  it('admin-only routes reject a member session', async () => {
    const { job } = await seedJob();
    const session = await member();
    const res = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/refreeze`, {
      method: 'POST',
      headers: headers(session),
    });
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
  });

  it('archiving needs ownership, which a non-owner editor does not have', async () => {
    const { job } = await seedJob();
    const session = await member();
    const res = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/archive`, {
      method: 'POST',
      headers: headers(session),
    });
    expect(res.status).toBe(403);
  });

  it('closing a job freezes job_result_lines, and corrections only work afterward', async () => {
    const { job, token } = await seedJob();
    const memberSession = await member();
    const adminSession = await admin();

    // Scan one known-unknown barcode before closing.
    await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });
    await SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        deviceId: 'device-1',
        events: [{ id: crypto.randomUUID(), kind: 'scan', barcode: '4710088410610', clientScannedAt: new Date().toISOString() }],
      }),
    });

    // Corrections before close are rejected (not closed yet).
    const tooEarly = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/corrections`, {
      method: 'POST',
      headers: headers(adminSession),
      body: JSON.stringify({ kind: 'correction', barcode: '4710088410610', quantity: 1, reason: 'test' }),
    });
    expect(tooEarly.status).toBe(409);

    const close = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/close`, {
      method: 'POST',
      headers: headers(memberSession),
    });
    expect(close.status).toBe(200);

    const db = testDb();
    const frozen = await db.selectFrom('job_result_lines').selectAll().where('job_id', '=', job.id).execute();
    expect(frozen).toHaveLength(1);
    expect(frozen[0]?.quantity).toBe(1);
    expect(frozen[0]?.line_type).toBe('unknown');

    // A member cannot correct a closed job (admin only).
    const memberTries = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/corrections`, {
      method: 'POST',
      headers: headers(memberSession),
      body: JSON.stringify({ kind: 'correction', barcode: '4710088410610', quantity: 1, reason: 'test' }),
    });
    expect(memberTries.status).toBe(403);

    // Admin correction re-freezes the result with the extra quantity.
    const correction = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/corrections`, {
      method: 'POST',
      headers: headers(adminSession),
      body: JSON.stringify({ kind: 'correction', barcode: '4710088410610', quantity: 3, reason: 'recount' }),
    });
    expect(correction.status).toBe(200);

    const refrozen = await db.selectFrom('job_result_lines').selectAll().where('job_id', '=', job.id).execute();
    expect(refrozen[0]?.quantity).toBe(4);
  });

  it('late-decisions requires admin once the job is closed, member suffices while open', async () => {
    const { job, token } = await seedJob();
    const memberSession = await member();
    const adminSession = await admin();

    await SELF.fetch('https://example.com/api/scan/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, deviceId: 'device-1', scannerName: 'Alice' }),
    });
    const db = testDb();
    await db.updateTable('jobs').set({ status: 'paused' }).where('id', '=', job.id).execute();

    const eventId = crypto.randomUUID();
    await SELF.fetch('https://example.com/api/scan/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        deviceId: 'device-1',
        events: [{ id: eventId, kind: 'scan', barcode: '4710088410610', clientScannedAt: new Date().toISOString() }],
      }),
    });

    const memberAccept = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/late-decisions`, {
      method: 'POST',
      headers: headers(memberSession),
      body: JSON.stringify({ eventIds: [eventId], decision: 'accepted' }),
    });
    expect(memberAccept.status).toBe(200);

    await db.updateTable('jobs').set({ status: 'closed' }).where('id', '=', job.id).execute();
    const memberAfterClose = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/late-decisions`, {
      method: 'POST',
      headers: headers(memberSession),
      body: JSON.stringify({ eventIds: [eventId], decision: 'accepted' }),
    });
    expect(memberAfterClose.status).toBe(403);

    const adminAfterClose = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}/late-decisions`, {
      method: 'POST',
      headers: headers(adminSession),
      body: JSON.stringify({ eventIds: [eventId], decision: 'accepted' }),
    });
    expect(adminAfterClose.status).toBe(200);
  });

  it('mapping CSV import previews then applies, rejecting location-prefix rows', async () => {
    const adminSession = await admin();
    const csv = 'barcode,sku,note\n4710088410610,SKU-1,Blue pen\nLOC-A1,SKU-2,Should be rejected\n';

    const preview = await SELF.fetch('https://example.com/api/console/mappings/import?dryRun=true', {
      method: 'POST',
      headers: { cookie: adminSession.cookieHeader, 'x-csrf-token': adminSession.csrfToken, 'content-type': 'text/csv' },
      body: csv,
    });
    expect(preview.status).toBe(200);
    const previewBody = await preview.json<{ diff: Array<{ status: string }> }>();
    expect(previewBody.diff.map((d) => d.status)).toEqual(['add', 'rejected']);

    const commit = await SELF.fetch('https://example.com/api/console/mappings/import?dryRun=false', {
      method: 'POST',
      headers: { cookie: adminSession.cookieHeader, 'x-csrf-token': adminSession.csrfToken, 'content-type': 'text/csv' },
      body: csv,
    });
    expect(commit.status).toBe(200);

    const db = testDb();
    const rows = await db.selectFrom('barcode_mappings').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sku).toBe('SKU-1');
  });

  it('deleting a job requires the exact name and writes a tombstone', async () => {
    const { job } = await seedJob({ name: 'Delete Me' });
    const adminSession = await admin();

    const wrongName = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}`, {
      method: 'DELETE',
      headers: headers(adminSession),
      body: JSON.stringify({ confirmName: 'Wrong Name' }),
    });
    expect(wrongName.status).toBe(400);

    const correct = await SELF.fetch(`https://example.com/api/console/jobs/${job.id}`, {
      method: 'DELETE',
      headers: headers(adminSession),
      body: JSON.stringify({ confirmName: 'Delete Me' }),
    });
    expect(correct.status).toBe(200);

    const db = testDb();
    const tombstone = await db.selectFrom('job_tombstones').selectAll().where('job_id', '=', job.id).executeTakeFirst();
    expect(tombstone?.name).toBe('Delete Me');
    const gone = await db.selectFrom('jobs').selectAll().where('id', '=', job.id).executeTakeFirst();
    expect(gone).toBeUndefined();
  });
});
