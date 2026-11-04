/** Writes roles the way Keycloak does: "client:role" under resource_access, a plain name as a realm role. */
export function roleClaims(roles: string[]): Record<string, unknown> {
  const realm: string[] = [];
  const clients: Record<string, { roles: string[] }> = {};
  for (const entry of roles) {
    const i = entry.indexOf(':');
    if (i < 0) realm.push(entry);
    else (clients[entry.slice(0, i)] ??= { roles: [] }).roles.push(entry.slice(i + 1));
  }
  return { realm_access: { roles: realm }, resource_access: clients };
}
