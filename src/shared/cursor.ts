/** Opaque pagination cursors: base64 of a NUL-ish-joined tuple of sort-key parts. */

const SEP = String.fromCharCode(1);

export function encodeCursor(parts: string[]): string {
  return btoa(parts.join(SEP));
}

export function decodeCursor(cursor: string): string[] {
  return atob(cursor).split(SEP);
}
