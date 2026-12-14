import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import migration from '../../migrations/0007_job_sharing.sql?raw';
import { upsertUser } from '../../src/db/users';
import { controlIdp, idpRefreshCalls, seedJob, sessionFor, testDb, type TestSession } from './helpers';

function call(session: TestSession, method: string, path: string, body?: unknown) {
  return SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { cookie: session.cookieHeader, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Unique subs per test, so the shared users and jobs tables never collide across tests. */
let counter = 0;
async function person(role: 'member' | 'admin' | 'none' = 'member') {
  const sub = `share-${role}-${++counter}`;
  const roles = role === 'member' ? [env.ALLOWED_ROLES] : role === 'admin' ? [env.ADMIN_ROLES] : [];
  const session = await sessionFor(sub, `Person ${sub}`, roles);
  await upsertUser(testDb(), { sub, name: `Person ${sub}`, photoUrl: null, now: new Date().toISOString() });
  return { sub, session };
}

async function createViaApi(owner: TestSession, name = 'Private job') {
  const res = await call(owner, 'POST', '/api/console/jobs', { name });
  expect(res.status).toBe(201);
  return (await res.json<{ job: { id: string } }>()).job.id;
}

async function share(owner: TestSession, jobId: string, sub: string, level: 'viewer' | 'editor') {
  const res = await call(owner, 'PUT', `/api/console/jobs/${jobId}/shares/${sub}`, { level });
  expect(res.status).toBe(200);
}

const J = (id: string) => `/api/console/jobs/${id}`;

describe('job ownership defaults', () => {
  it('a job created through the API is private, owned by its creator, and hidden from other members', async () => {
    const owner = await person();
    const other = await person();
    const id = await createViaApi(owner.session);

    const row = await testDb().selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.owner_sub).toBe(owner.sub);
    expect(row.general_access).toBe('off');

    const own = await call(owner.session, 'GET', J(id));
    expect(own.status).toBe(200);
    expect((await own.json<{ job: { myAccess: string; owner: { sub: string; name: string }; generalAccess: string } }>()).job).toMatchObject({
      myAccess: 'owner',
      owner: { sub: owner.sub, name: `Person ${owner.sub}` },
      generalAccess: 'off',
    });

    const res = await call(other.session, 'GET', J(id));
    expect(res.status).toBe(404);
    expect((await res.json<{ error: { message: string } }>()).error.message).toBe('Job not found');
    const missing = await call(other.session, 'GET', J('01NOSUCHJOB'));
    expect((await missing.json<{ error: { message: string } }>()).error.message).toBe('Job not found');
  });
});

describe('migration backfill', () => {
  it('gives pre-existing jobs owner = creator and general access = edit, and fills users', async () => {
    const db = testDb();
    const legacy = await seedJob({ ownerSub: 'legacy-sub', ownerName: 'Legacy Owner', generalAccess: 'off' });
    // Put the row back in its pre-migration shape, then run the migration's data statements.
    await db.updateTable('jobs').set({ owner_sub: '', general_access: 'off' }).where('id', '=', legacy.job.id).execute();
    await db.deleteFrom('users').where('sub', '=', 'legacy-sub').execute();

    const statements = migration
      .split(';')
      .map((q) => q.trim())
      .filter((q) => /^(INSERT OR IGNORE INTO users|INSERT INTO users|UPDATE jobs)/m.test(q.replace(/^--.*$/gm, '').trim()));
    expect(statements.length).toBe(4);
    for (const q of statements) await env.DB.prepare(q).run();

    const row = await db.selectFrom('jobs').selectAll().where('id', '=', legacy.job.id).executeTakeFirstOrThrow();
    expect(row.owner_sub).toBe('legacy-sub');
    expect(row.general_access).toBe('edit');
    const user = await db.selectFrom('users').selectAll().where('sub', '=', 'legacy-sub').executeTakeFirst();
    expect(user?.name).toBe('Legacy Owner');
  });
});

describe('role x action matrix', () => {
  async function setup() {
    const owner = await person();
    const viewer = await person();
    const editor = await person();
    const stranger = await person();
    const admin = await person('admin');
    const id = await createViaApi(owner.session);
    await share(owner.session, id, viewer.sub, 'viewer');
    await share(owner.session, id, editor.sub, 'editor');
    return { id, owner, viewer, editor, stranger, admin };
  }

  const reads = ['/summary', '/events', '/changes', '/export/summary.csv', '/export/events.csv', '/mappings', '/mappings/export.csv', ''];
  const editorReads = ['/qr', '/devices'];

  it('viewers read; editors also get the QR and devices; strangers get 404 everywhere', async () => {
    const { id, owner, viewer, editor, stranger, admin } = await setup();
    for (const path of reads) {
      for (const who of [owner, viewer, editor, admin]) expect((await call(who.session, 'GET', J(id) + path)).status, `${path} ${who.sub}`).toBe(200);
      expect((await call(stranger.session, 'GET', J(id) + path)).status, `${path} stranger`).toBe(404);
    }
    for (const path of editorReads) {
      expect((await call(viewer.session, 'GET', J(id) + path)).status, `${path} viewer`).toBe(403);
      for (const who of [owner, editor, admin]) expect((await call(who.session, 'GET', J(id) + path)).status, `${path} ${who.sub}`).toBe(200);
      expect((await call(stranger.session, 'GET', J(id) + path)).status, `${path} stranger`).toBe(404);
    }
  });

  it('viewers cannot run editor actions, editors can', async () => {
    const { id, viewer, editor, stranger } = await setup();
    const attempts: Array<[string, string, unknown]> = [
      ['PATCH', '', { name: 'Renamed' }],
      ['POST', '/pause', undefined],
      ['POST', '/regenerate-token', undefined],
      ['POST', '/mappings', { barcode: '8001', sku: 'SKU-X' }],
      ['POST', '/devices/dev-1/revoke', undefined],
      ['POST', '/late-decisions', { eventIds: [crypto.randomUUID()], decision: 'accepted' }],
    ];
    for (const [method, path, body] of attempts) {
      expect((await call(viewer.session, method, J(id) + path, body)).status, `viewer ${method} ${path}`).toBe(403);
      expect((await call(stranger.session, method, J(id) + path, body)).status, `stranger ${method} ${path}`).toBe(404);
    }
    expect((await call(editor.session, 'PATCH', J(id), { name: 'Renamed' })).status).toBe(200);
    expect((await call(editor.session, 'POST', J(id) + '/pause')).status).toBe(200);
    expect((await call(editor.session, 'POST', J(id) + '/resume')).status).toBe(200);
    expect((await call(editor.session, 'POST', J(id) + '/regenerate-token')).status).toBe(200);
    expect((await call(editor.session, 'POST', J(id) + '/mappings', { barcode: '8001', sku: 'SKU-X' })).status).toBe(201);
    expect((await call(editor.session, 'POST', J(id) + '/close')).status).toBe(200);
  });

  it('closed jobs: editors cannot change mappings or decide late events, admins can', async () => {
    const { id, editor, admin } = await setup();
    expect((await call(editor.session, 'POST', J(id) + '/close')).status).toBe(200);
    expect((await call(editor.session, 'POST', J(id) + '/mappings', { barcode: '8002', sku: 'S', reason: 'x' })).status).toBe(403);
    expect((await call(editor.session, 'POST', J(id) + '/late-decisions', { eventIds: [crypto.randomUUID()], decision: 'accepted' })).status).toBe(403);
    expect((await call(editor.session, 'POST', J(id) + '/refreeze')).status).toBe(403);
    expect((await call(admin.session, 'POST', J(id) + '/refreeze')).status).toBe(200);
  });

  it('share management, transfer, archive and delete need ownership (admins count)', async () => {
    const { id, viewer, editor, stranger, admin, owner } = await setup();
    const other = await person();
    for (const who of [viewer, editor]) {
      expect((await call(who.session, 'GET', J(id) + '/shares')).status).toBe(403);
      expect((await call(who.session, 'PUT', J(id) + `/shares/${other.sub}`, { level: 'viewer' })).status).toBe(403);
      expect((await call(who.session, 'DELETE', J(id) + `/shares/${viewer.sub}`)).status).toBe(403);
      expect((await call(who.session, 'PUT', J(id) + '/general-access', { level: 'edit' })).status).toBe(403);
      expect((await call(who.session, 'POST', J(id) + '/transfer', { sub: other.sub })).status).toBe(403);
      expect((await call(who.session, 'POST', J(id) + '/archive')).status).toBe(403);
      expect((await call(who.session, 'POST', J(id) + '/unarchive')).status).toBe(403);
      expect((await call(who.session, 'DELETE', J(id), { confirmName: 'Private job' })).status).toBe(403);
    }
    expect((await call(stranger.session, 'GET', J(id) + '/shares')).status).toBe(404);
    expect((await call(stranger.session, 'POST', J(id) + '/archive')).status).toBe(404);
    expect((await call(admin.session, 'GET', J(id) + '/shares')).status).toBe(200);
    expect((await call(owner.session, 'POST', J(id) + '/archive')).status).toBe(200);
    expect((await call(admin.session, 'POST', J(id) + '/unarchive')).status).toBe(200);
  });

  it('a share cannot outlive the member role', async () => {
    const { id, editor } = await setup();
    const roleless = await sessionFor(editor.sub, 'x', []);
    const res = await call(roleless, 'GET', J(id));
    expect(res.status).toBe(403);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('missing_role');
  });
});

describe('general access', () => {
  it('view lets every member read, edit lets every member edit, and a share raises above it', async () => {
    const owner = await person();
    const member = await person();
    const id = await createViaApi(owner.session);

    expect((await call(member.session, 'GET', J(id))).status).toBe(404);
    expect((await call(owner.session, 'PUT', J(id) + '/general-access', { level: 'view' })).status).toBe(200);
    expect((await call(member.session, 'GET', J(id) + '/summary')).status).toBe(200);
    expect((await call(member.session, 'POST', J(id) + '/pause')).status).toBe(403);

    await share(owner.session, id, member.sub, 'editor');
    expect((await call(member.session, 'POST', J(id) + '/pause')).status).toBe(200);

    expect((await call(owner.session, 'DELETE', J(id) + `/shares/${member.sub}`)).status).toBe(200);
    expect((await call(owner.session, 'PUT', J(id) + '/general-access', { level: 'edit' })).status).toBe(200);
    expect((await call(member.session, 'POST', J(id) + '/resume')).status).toBe(200);

    expect((await call(owner.session, 'PUT', J(id) + '/general-access', { level: 'off' })).status).toBe(200);
    expect((await call(member.session, 'GET', J(id))).status).toBe(404);
    expect((await call(owner.session, 'PUT', J(id) + '/general-access', { level: 'bogus' })).status).toBe(400);
  });
});

describe('job list', () => {
  it('filters by access and scope, and admins see every job', async () => {
    const me = await person();
    const them = await person();
    const admin = await person('admin');
    const mine = await createViaApi(me.session, 'Mine');
    const theirsPrivate = await createViaApi(them.session, 'Theirs private');
    const theirsShared = await createViaApi(them.session, 'Theirs shared');
    const theirsGeneral = await createViaApi(them.session, 'Theirs general');
    await share(them.session, theirsShared, me.sub, 'viewer');
    await call(them.session, 'PUT', J(theirsGeneral) + '/general-access', { level: 'view' });

    const ids = async (s: TestSession, qs = '') =>
      (await (await call(s, 'GET', `/api/console/jobs${qs}`)).json<{ jobs: Array<{ id: string; myAccess: string }> }>()).jobs.map((j) => j.id);

    const all = await ids(me.session);
    expect(all).toContain(mine);
    expect(all).toContain(theirsShared);
    expect(all).toContain(theirsGeneral);
    expect(all).not.toContain(theirsPrivate);
    expect(await ids(me.session, '?scope=mine')).toEqual([mine]);
    const shared = await ids(me.session, '?scope=shared');
    // Other tests' jobs with general access are visible too, so check membership, not equality.
    expect(shared).toEqual(expect.arrayContaining([theirsShared, theirsGeneral]));
    expect(shared).not.toContain(mine);
    expect(shared).not.toContain(theirsPrivate);

    const adminAll = await ids(admin.session);
    expect(adminAll).toEqual(expect.arrayContaining([mine, theirsPrivate, theirsShared, theirsGeneral]));
    // Admin power is not "shared with me": only general access or a real share counts.
    const adminShared = await ids(admin.session, '?scope=shared');
    expect(adminShared).toContain(theirsGeneral);
    expect(adminShared).not.toContain(theirsPrivate);
    expect(adminShared).not.toContain(mine);
    expect(await ids(admin.session, '?scope=mine')).toEqual([]);

    const row = (await (await call(me.session, 'GET', '/api/console/jobs?scope=shared')).json<{ jobs: Array<{ id: string; myAccess: string; owner: { name: string } }> }>()).jobs;
    expect(row.find((j) => j.id === theirsShared)).toMatchObject({ myAccess: 'viewer', owner: { name: `Person ${them.sub}` } });
    expect(row.find((j) => j.id === theirsGeneral)?.myAccess).toBe('viewer');
  });
});

describe('share endpoints', () => {
  it('validates targets and levels, lists shares with names, and removes them', async () => {
    const owner = await person();
    const target = await person();
    const id = await createViaApi(owner.session);

    expect((await call(owner.session, 'PUT', J(id) + `/shares/${target.sub}`, { level: 'owner' })).status).toBe(400);
    expect((await call(owner.session, 'PUT', J(id) + `/shares/${owner.sub}`, { level: 'viewer' })).status).toBe(400);
    expect((await call(owner.session, 'PUT', J(id) + '/shares/never-logged-in', { level: 'viewer' })).status).toBe(404);

    await share(owner.session, id, target.sub, 'viewer');
    await share(owner.session, id, target.sub, 'editor');
    const list = await (await call(owner.session, 'GET', J(id) + '/shares')).json<{ generalAccess: string; shares: Array<{ sub: string; name: string; level: string }> }>();
    expect(list.generalAccess).toBe('off');
    expect(list.shares).toMatchObject([{ sub: target.sub, name: `Person ${target.sub}`, level: 'editor' }]);

    expect((await call(owner.session, 'DELETE', J(id) + `/shares/${target.sub}`)).status).toBe(200);
    expect((await call(owner.session, 'DELETE', J(id) + `/shares/${target.sub}`)).status).toBe(404);
    expect((await call(target.session, 'GET', J(id))).status).toBe(404);
  });

  it('does not touch updated_at or the change log (the external API stays unchanged)', async () => {
    const owner = await person();
    const target = await person();
    const id = await createViaApi(owner.session);
    const db = testDb();
    const before = await db.selectFrom('jobs').select('updated_at').where('id', '=', id).executeTakeFirstOrThrow();
    const logBefore = await db.selectFrom('change_log').select('seq').orderBy('seq', 'desc').executeTakeFirst();

    await share(owner.session, id, target.sub, 'editor');
    await call(owner.session, 'PUT', J(id) + '/general-access', { level: 'view' });
    await call(owner.session, 'POST', J(id) + '/transfer', { sub: target.sub });

    const after = await db.selectFrom('jobs').select('updated_at').where('id', '=', id).executeTakeFirstOrThrow();
    const logAfter = await db.selectFrom('change_log').select('seq').orderBy('seq', 'desc').executeTakeFirst();
    expect(after.updated_at).toBe(before.updated_at);
    expect(logAfter?.seq).toBe(logBefore?.seq);
  });

  it('transfers ownership: the old owner becomes an editor and the new owner loses their own share', async () => {
    const owner = await person();
    const target = await person();
    const id = await createViaApi(owner.session);
    await share(owner.session, id, target.sub, 'viewer');

    expect((await call(owner.session, 'POST', J(id) + '/transfer', { sub: owner.sub })).status).toBe(400);
    expect((await call(owner.session, 'POST', J(id) + '/transfer', { sub: 'never-logged-in' })).status).toBe(404);
    expect((await call(owner.session, 'POST', J(id) + '/transfer', { sub: target.sub })).status).toBe(200);

    const db = testDb();
    const row = await db.selectFrom('jobs').select('owner_sub').where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.owner_sub).toBe(target.sub);
    const shares = await db.selectFrom('job_shares').selectAll().where('job_id', '=', id).execute();
    expect(shares.map((s) => [s.user_sub, s.level])).toEqual([[owner.sub, 'editor']]);

    expect((await call(target.session, 'GET', J(id) + '/shares')).status).toBe(200);
    expect((await call(owner.session, 'GET', J(id) + '/shares')).status).toBe(403);
    expect((await call(owner.session, 'POST', J(id) + '/pause')).status).toBe(200);
  });
});

describe('owner delete', () => {
  it('re-authenticates with the IdP first, and a role removed at the IdP blocks it', async () => {
    const owner = await person();
    const id = await createViaApi(owner.session, 'Owner Deletes');
    const before = await idpRefreshCalls(owner.session);
    const res = await call(owner.session, 'DELETE', J(id), { confirmName: 'Owner Deletes' });
    expect(res.status).toBe(200);
    expect(await idpRefreshCalls(owner.session)).toBeGreaterThan(before);
    expect(await testDb().selectFrom('jobs').select('id').where('id', '=', id).executeTakeFirst()).toBeUndefined();
    expect(await testDb().selectFrom('job_shares').select('job_id').where('job_id', '=', id).execute()).toEqual([]);

    const owner2 = await person();
    const id2 = await createViaApi(owner2.session, 'Stays');
    await controlIdp(owner2.session, { roles: [] });
    const blocked = await call(owner2.session, 'DELETE', J(id2), { confirmName: 'Stays' });
    expect(blocked.status).toBe(403);
    expect(await testDb().selectFrom('jobs').select('id').where('id', '=', id2).executeTakeFirst()).toBeDefined();
  });

  it('deleting a shared job removes its shares', async () => {
    const owner = await person();
    const target = await person();
    const id = await createViaApi(owner.session, 'Shared delete');
    await share(owner.session, id, target.sub, 'viewer');
    expect((await call(owner.session, 'DELETE', J(id), { confirmName: 'Shared delete' })).status).toBe(200);
    expect(await testDb().selectFrom('job_shares').select('job_id').where('job_id', '=', id).execute()).toEqual([]);
  });
});

describe('user search', () => {
  it('searches names case-insensitively, caps at 20, and returns nothing for an empty query', async () => {
    const me = await person();
    const db = testDb();
    const now = new Date().toISOString();
    for (let i = 0; i < 25; i++) await upsertUser(db, { sub: `zq-${i}`, name: `Zqwerty ${i}`, photoUrl: i === 0 ? 'https://x.example/a.png' : null, now });
    await upsertUser(db, { sub: 'pct', name: '100% Real', photoUrl: null, now });

    const search = async (q: string) =>
      (await (await call(me.session, 'GET', `/api/console/users?q=${encodeURIComponent(q)}`)).json<{ users: Array<{ sub: string; name: string; photoUrl: string | null }> }>()).users;
    expect(await search('')).toEqual([]);
    expect((await search('zQWERTY')).length).toBe(20);
    expect((await search('zqwerty 0'))[0]).toEqual({ sub: 'zq-0', name: 'Zqwerty 0', photoUrl: 'https://x.example/a.png' });
    expect((await search('%')).map((u) => u.sub)).toEqual(['pct']);

    const roleless = await sessionFor('nobody-sub', 'Nobody', []);
    expect((await call(roleless, 'GET', '/api/console/users?q=z')).status).toBe(403);
  });
});
