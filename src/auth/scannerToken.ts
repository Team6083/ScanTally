/**
 * Scanner join token: 32 random bytes, base64url. Stored as a SHA-256 hash for lookup, plus an
 * AES-GCM ciphertext so the console can re-display it for the QR code. See spec.md "Scanner
 * token".
 */

import { base64StdToBytes, base64UrlToBytes, bytesToBase64Url, bytesToHex } from './base64';

export function generateScannerToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytesToBase64Url(bytes);
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return bytesToHex(new Uint8Array(digest));
}

async function importEncKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', base64StdToBytes(secret), { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptToken(token: string, keySecret: string): Promise<string> {
  const key = await importEncKey(keySecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token)),
  );
  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  return bytesToBase64Url(combined);
}

export async function decryptToken(enc: string, keySecret: string): Promise<string> {
  const key = await importEncKey(keySecret);
  const combined = base64UrlToBytes(enc);
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}
