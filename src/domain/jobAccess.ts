/**
 * Per-job access levels. Pure, no I/O.
 *
 * Access to a job is the highest of: ownership, the job's general access, and a per-user share.
 * Admins always act as owner. The member role check is separate and always applies on top.
 */

export type AccessLevel = 'none' | 'viewer' | 'editor' | 'owner';
export type GeneralAccess = 'off' | 'view' | 'edit';
export type ShareLevel = 'viewer' | 'editor';

const RANK: Record<AccessLevel, number> = { none: 0, viewer: 1, editor: 2, owner: 3 };

export function accessAtLeast(level: AccessLevel, min: Exclude<AccessLevel, 'none'>): boolean {
  return RANK[level] >= RANK[min];
}

function maxLevel(a: AccessLevel, b: AccessLevel): AccessLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

export function generalAccessLevel(general: GeneralAccess): AccessLevel {
  return general === 'edit' ? 'editor' : general === 'view' ? 'viewer' : 'none';
}

export interface AccessInput {
  isAdmin: boolean;
  isOwner: boolean;
  generalAccess: GeneralAccess;
  shareLevel: ShareLevel | null;
}

export function resolveAccess(input: AccessInput): AccessLevel {
  if (input.isAdmin || input.isOwner) return 'owner';
  return maxLevel(generalAccessLevel(input.generalAccess), input.shareLevel ?? 'none');
}
