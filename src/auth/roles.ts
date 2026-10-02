/** Reads a dot-path claim (e.g. "resource_access.scantally-console.roles") out of a JWT payload. */
export function getClaimRoles(payload: Record<string, unknown>, path: string): string[] {
  let cur: unknown = payload;
  for (const part of path.split('.')) {
    if (typeof cur !== 'object' || cur === null) return [];
    cur = (cur as Record<string, unknown>)[part];
  }
  return Array.isArray(cur) ? cur.filter((v): v is string => typeof v === 'string') : [];
}

export function hasRole(roles: string[], role: string): boolean {
  return roles.includes(role);
}
