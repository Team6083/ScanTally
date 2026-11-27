/** ES2017-safe locale negotiation shared by the scanner and the console. */

/**
 * Picks the best registered locale for the given preferences (most preferred first): exact match
 * (case-insensitive), then the bare language (`zh-TW` -> `zh`, `en-US` -> `en`), else `fallback`.
 */
export function resolveLocale(
  preferred: ReadonlyArray<string | null | undefined>,
  available: readonly string[],
  fallback: string,
): string {
  const byLower: Record<string, string> = {};
  for (const a of available) byLower[a.toLowerCase()] = a;
  for (const p of preferred) {
    if (!p) continue;
    const lower = p.toLowerCase();
    const exact = byLower[lower];
    if (exact) return exact;
    const base = byLower[lower.split('-')[0]!];
    if (base) return base;
  }
  return fallback;
}

export function browserLanguages(): string[] {
  // Typed structurally so this file also compiles in the (DOM-less) worker tsconfig.
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } }).navigator;
  if (!nav) return [];
  const list = nav.languages && nav.languages.length > 0 ? Array.from(nav.languages) : [nav.language];
  return list.filter((l): l is string => !!l);
}
