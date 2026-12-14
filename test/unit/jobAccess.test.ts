import { describe, expect, it } from 'vitest';
import {
  accessAtLeast,
  resolveAccess,
  type AccessLevel,
  type GeneralAccess,
  type ShareLevel,
} from '../../src/domain/jobAccess';

const base = { isAdmin: false, isOwner: false, generalAccess: 'off' as GeneralAccess, shareLevel: null as ShareLevel | null };

describe('resolveAccess', () => {
  it('gives nothing without ownership, share or general access', () => {
    expect(resolveAccess(base)).toBe('none');
  });

  it('admins and owners act as owner whatever the sharing says', () => {
    expect(resolveAccess({ ...base, isAdmin: true })).toBe('owner');
    expect(resolveAccess({ ...base, isOwner: true })).toBe('owner');
  });

  const cases: Array<[GeneralAccess, ShareLevel | null, AccessLevel]> = [
    ['off', null, 'none'],
    ['off', 'viewer', 'viewer'],
    ['off', 'editor', 'editor'],
    ['view', null, 'viewer'],
    ['view', 'viewer', 'viewer'],
    ['view', 'editor', 'editor'],
    ['edit', null, 'editor'],
    ['edit', 'viewer', 'editor'],
    ['edit', 'editor', 'editor'],
  ];
  it.each(cases)('general %s with share %s resolves to %s (the higher of the two)', (generalAccess, shareLevel, expected) => {
    expect(resolveAccess({ ...base, generalAccess, shareLevel })).toBe(expected);
  });
});

describe('accessAtLeast', () => {
  it('orders none < viewer < editor < owner', () => {
    expect(accessAtLeast('none', 'viewer')).toBe(false);
    expect(accessAtLeast('viewer', 'viewer')).toBe(true);
    expect(accessAtLeast('viewer', 'editor')).toBe(false);
    expect(accessAtLeast('editor', 'editor')).toBe(true);
    expect(accessAtLeast('editor', 'owner')).toBe(false);
    expect(accessAtLeast('owner', 'owner')).toBe(true);
  });
});
