/**
 * Barcode normalization. Pure, no I/O - see spec.md "Barcode normalization and resolution".
 */

export const MAX_BARCODE_LENGTH = 128;

function codePointRange(start: number, end: number): string {
  let out = '';
  for (let cp = start; cp <= end; cp += 1) out += String.fromCodePoint(cp);
  return out;
}

// ASCII control (0x00-0x1F, 0x7F) and zero-width characters (0x200B-0x200D, 0xFEFF).
const STRIP_CHARS =
  codePointRange(0x00, 0x1f) + String.fromCodePoint(0x7f) + codePointRange(0x200b, 0x200d) + String.fromCodePoint(0xfeff);
const STRIP_PATTERN = new RegExp(`[${STRIP_CHARS}]`, 'gu');

export type NormalizationResult =
  | { ok: true; norm: string; ean: string }
  | { ok: false; reason: 'empty' | 'too_long' };

/** UPC-A (12 digits) -> EAN-13 by prepending "0"; anything else passes through unchanged. */
export function toEan13(norm: string): string {
  return /^\d{12}$/.test(norm) ? `0${norm}` : norm;
}

export function normalizeBarcode(raw: string): NormalizationResult {
  const stripped = raw.replace(STRIP_PATTERN, '');
  const trimmed = stripped.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'empty' };
  if (trimmed.length > MAX_BARCODE_LENGTH) return { ok: false, reason: 'too_long' };
  return { ok: true, norm: trimmed, ean: toEan13(trimmed) };
}
