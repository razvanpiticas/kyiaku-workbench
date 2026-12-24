/** One value for each 10 ms of sound: how loud its loudest sample is, in thirds of a decibel over -85 dB. */
export type Levels = Uint8Array

export const LEVEL_MS = 10
const LOUDEST = 255
export const STEPS_FOR_A_DECIBEL = 3
const FULL_SCALE = 32_768

export function levelOf(peak: number): number {
  return peak === 0 ? 0 : levelAt(20 * Math.log10(peak / FULL_SCALE))
}

export function levelAt(decibels: number): number {
  return Math.min(LOUDEST, Math.max(0, Math.round(LOUDEST + decibels * STEPS_FOR_A_DECIBEL)))
}

/** Speech stands above this. In a noisy recording it lies over the noise itself. */
export function quietLevel(levels: Levels): number {
  const sorted = Uint8Array.from(levels).sort()
  const noise = sorted[Math.floor(sorted.length / 10)] ?? 0
  return Math.max(levelAt(-35), noise + 6 * STEPS_FOR_A_DECIBEL)
}

/**
 * Nothing is said at or under this. Unlike `quietLevel` it goes by how loud this speech is, so it also holds for a recording that is
 * very soft: well under loud speech, or a little over the noise where that is louder. Always under speech, also beside music.
 */
export function calmLevel(levels: Levels): number {
  const sorted = Uint8Array.from(levels).sort()
  const noise = sorted[Math.floor(sorted.length / 10)] ?? 0
  const speech = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  return Math.max(Math.min(noise + 4 * STEPS_FOR_A_DECIBEL, speech - 10 * STEPS_FOR_A_DECIBEL), speech - 22 * STEPS_FOR_A_DECIBEL)
}
