import { describe, expect, it } from 'vitest';
import { consoleRoles, extractRoles, hasAnyRole } from '../../src/auth/roles';

const payload = {
  realm_access: { roles: ['staff', 'offline_access'] },
  resource_access: {
    'scantally-console': { roles: ['inventory-member'] },
    other: { roles: ['viewer'] },
  },
};
const PATH = 'resource_access.scantally-console.roles';

describe('extractRoles', () => {
  it('returns the union of realm roles and client roles ("client:role")', () => {
    expect(extractRoles(payload, PATH).sort()).toEqual(
      ['inventory-member', 'offline_access', 'other:viewer', 'scantally-console:inventory-member', 'staff'].sort(),
    );
  });

  it('keeps roles at a custom claim path under their plain name', () => {
    expect(extractRoles({ roles: ['x'] }, 'roles')).toEqual(['x']);
  });

  it('ignores malformed claims', () => {
    expect(extractRoles({ realm_access: 'nope', resource_access: { a: 1, b: { roles: 'x' }, c: null } }, PATH)).toEqual([]);
    expect(extractRoles({}, PATH)).toEqual([]);
  });
});

describe('hasAnyRole', () => {
  it('matches on any listed role and never on an empty list', () => {
    expect(hasAnyRole(['a', 'b'], ['x', 'b'])).toBe(true);
    expect(hasAnyRole(['a'], ['x'])).toBe(false);
    expect(hasAnyRole(['a'], [])).toBe(false);
  });
});

describe('consoleRoles', () => {
  it('lets an admin in even when they are not in ALLOWED_ROLES', () => {
    expect(consoleRoles(['boss'], { ALLOWED_ROLES: 'member', ADMIN_ROLES: 'boss' })).toEqual({ isAdmin: true, isMember: true });
  });

  it('keeps members who are not admins out of admin', () => {
    expect(consoleRoles(['member'], { ALLOWED_ROLES: 'member', ADMIN_ROLES: 'boss' })).toEqual({ isAdmin: false, isMember: true });
  });

  it('refuses a user with neither role when ALLOWED_ROLES is set', () => {
    expect(consoleRoles(['nobody'], { ALLOWED_ROLES: 'member', ADMIN_ROLES: 'boss' })).toEqual({ isAdmin: false, isMember: false });
  });

  it('lets every logged-in user in when ALLOWED_ROLES is unset, but still not into admin', () => {
    expect(consoleRoles([], { ADMIN_ROLES: 'boss' })).toEqual({ isAdmin: false, isMember: true });
  });

  it('matches client roles written as "client:role" and realm roles by plain name', () => {
    const env = { ALLOWED_ROLES: 'realm-role,app:client-role', ADMIN_ROLES: 'boss' };
    expect(consoleRoles(['app:client-role'], env).isMember).toBe(true);
    expect(consoleRoles(['realm-role'], env).isMember).toBe(true);
    expect(consoleRoles(['client-role'], env).isMember).toBe(false);
  });

  it('works with the deprecated ROLE_* names', () => {
    expect(consoleRoles(['m'], { ROLE_MEMBER: 'm', ROLE_ADMIN: 'a' })).toEqual({ isAdmin: false, isMember: true });
    expect(consoleRoles(['a'], { ROLE_MEMBER: 'm', ROLE_ADMIN: 'a' })).toEqual({ isAdmin: true, isMember: true });
  });
});
