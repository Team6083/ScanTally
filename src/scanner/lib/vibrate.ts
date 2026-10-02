function vibrate(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(pattern);
  }
}

export function vibrateKnown(): void {
  vibrate(60);
}

export function vibrateUnknown(): void {
  vibrate([60, 80, 60]);
}

export function vibrateRejected(): void {
  vibrate(300);
}
