/** Generated tones via Web Audio (spec: "no audio files"). */

type AudioCtor = typeof AudioContext;

function getAudioCtor(): AudioCtor | null {
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

let ctx: AudioContext | null = null;

/** Call this from the first user gesture (first Enter/tap) so autoplay policies don't block sound. */
export function unlockAudio(): void {
  if (ctx) {
    if (ctx.state === 'suspended') void ctx.resume();
    return;
  }
  const Ctor = getAudioCtor();
  if (!Ctor) return;
  ctx = new Ctor();
}

function tone(freq: number, startOffsetMs: number, durationMs: number, volume: number = 0.9): void {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.frequency.value = freq;
  osc.type = 'triangle';

  const start = ctx.currentTime + startOffsetMs / 1000;
  const duration = durationMs / 1000;

  gain.gain.setValueAtTime(0.0001, start);

  gain.gain.linearRampToValueAtTime(volume, start + 0.01);
  gain.gain.linearRampToValueAtTime(0.0001, start + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(start);
  osc.stop(start + duration + 0.02);
}

export function playKnownSound(): void {
  tone(1800, 0, 110);
}

export function playUnknownSound(): void {
  tone(1000, 0, 90);
  tone(1000, 140, 90);
}

/** Two descending mid tones: distinct from known (one high), unknown (two equal) and rejected (one low long). */
export function playWarningSound(): void {
  tone(1300, 0, 120);
  tone(750, 160, 160);
}

export function playRejectedSound(): void {
  tone(280, 0, 380);
}
