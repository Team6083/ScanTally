/**
 * Symmetric JWE helpers for the short-lived st_oauth cookie (OAuth state and PKCE verifier) used
 * across the redirect to the IdP and back. The console session cookie is not a JWE; see
 * sessionCookie.ts. "dir" + A256GCM: OAUTH_STATE_KEY is used directly as the 256-bit
 * content-encryption key.
 */

import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { base64StdToBytes } from './base64';

async function importKey(secret: string): Promise<Uint8Array> {
  const bytes = base64StdToBytes(secret);
  if (bytes.length !== 32) throw new Error('OAUTH_STATE_KEY must decode to 32 bytes (AES-256)');
  return bytes;
}

export async function encryptJwe(claims: JWTPayload, secret: string, expiresIn: string): Promise<string> {
  const key = await importKey(secret);
  return new EncryptJWT(claims)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .encrypt(key);
}

export async function decryptJwe<T extends JWTPayload = JWTPayload>(jwe: string, secret: string): Promise<T> {
  const key = await importKey(secret);
  const { payload } = await jwtDecrypt(jwe, key);
  return payload as T;
}
