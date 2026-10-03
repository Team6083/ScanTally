/**
 * Console session cookie. The cookie carries only a random 32-byte value plus an HMAC signature;
 * the session itself lives in D1, keyed by the SHA-256 of that random value.
 */

import { base64StdToBytes, base64UrlToBytes, bytesToBase64Url, bytesToHex } from './base64';

async function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', base64StdToBytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export interface NewSessionCookie {
  /** Value for the Set-Cookie header: "<random>.<signature>". */
  cookieValue: string;
  /** Primary key of the sessions row. */
  sessionId: string;
}

/** SHA-256 (hex) of the raw random value, so a database leak does not yield usable cookies. */
export async function sessionIdFor(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', base64UrlToBytes(raw));
  return bytesToHex(new Uint8Array(digest));
}

export async function createSessionCookie(secret: string): Promise<NewSessionCookie> {
  const raw = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), new TextEncoder().encode(raw)),
  );
  return { cookieValue: `${raw}.${bytesToBase64Url(signature)}`, sessionId: await sessionIdFor(raw) };
}

/** Returns the sessions row id for a validly signed cookie, or null for anything else. */
export async function readSessionCookie(cookieValue: string, secret: string): Promise<string | null> {
  const [raw, signature, ...rest] = cookieValue.split('.');
  if (!raw || !signature || rest.length > 0) return null;
  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(secret, 'verify'),
      base64UrlToBytes(signature),
      new TextEncoder().encode(raw),
    );
    return valid ? await sessionIdFor(raw) : null;
  } catch {
    return null;
  }
}
