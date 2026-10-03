/** OIDC discovery document, cached per-issuer for an hour. */

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  revocation_endpoint?: string;
}

const DISCOVERY_CACHE_MS = 60 * 60 * 1000;
const cache = new Map<string, { doc: OidcDiscovery; fetchedAt: number }>();

export async function getDiscovery(issuer: string): Promise<OidcDiscovery> {
  const cached = cache.get(issuer);
  if (cached && Date.now() - cached.fetchedAt < DISCOVERY_CACHE_MS) return cached.doc;

  const base = issuer.endsWith('/') ? issuer : `${issuer}/`;
  const url = new URL('.well-known/openid-configuration', base);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OIDC discovery failed for ${issuer}: ${res.status}`);
  const doc = (await res.json()) as OidcDiscovery;
  cache.set(issuer, { doc, fetchedAt: Date.now() });
  return doc;
}
