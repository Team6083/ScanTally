import { describe, expect, it } from 'vitest';
import { consoleRoles, extractRoles, hasAnyRole } from '../../src/auth/roles';

const payload = {
  realm_access: { roles: ['staff', 'offline_access'] },
  resource_access: {
    'scantally-console': { roles: ['inventory-member'] },
    other: { roles: ['viewer'] },
  },
};

describe('extractRoles', () => {
  it('returns realm roles by name and client roles as "client:role", nothing else', () => {
    expect(extractRoles(payload).sort()).toEqual(['offline_access', 'other:viewer', 'scantally-console:inventory-member', 'staff'].sort());
  });

  it('does not expose a client role under its plain name', () => {
    expect(extractRoles(payload)).not.toContain('inventory-member');
  });

  it('ignores a top-level "roles" claim and malformed claims', () => {
    expect(extractRoles({ roles: ['x'] })).toEqual([]);
    expect(extractRoles({ realm_access: 'nope', resource_access: { a: 1, b: { roles: 'x' }, c: null } })).toEqual([]);
    expect(extractRoles({})).toEqual([]);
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

  it('a plain name is a realm role: a client role of the same name does not match', () => {
    const env = { ALLOWED_ROLES: 'admin', ADMIN_ROLES: 'admin' };
    expect(consoleRoles(extractRoles({ realm_access: { roles: ['admin'] } }), env).isAdmin).toBe(true);
    expect(consoleRoles(extractRoles({ resource_access: { app: { roles: ['admin'] } } }), env)).toEqual({ isAdmin: false, isMember: false });
  });

  it('"client:role" is a client role: a realm role of the same name does not match another client', () => {
    const env = { ALLOWED_ROLES: 'app:member', ADMIN_ROLES: 'app:admin' };
    expect(consoleRoles(extractRoles({ resource_access: { app: { roles: ['member'] } } }), env)).toEqual({ isAdmin: false, isMember: true });
    expect(consoleRoles(extractRoles({ resource_access: { other: { roles: ['member'] } } }), env).isMember).toBe(false);
    expect(consoleRoles(extractRoles({ realm_access: { roles: ['member'] } }), env).isMember).toBe(false);
  });
});
