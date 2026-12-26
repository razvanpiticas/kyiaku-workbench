import type { SoundPlace } from "./jobs.ts"
import type { PlacedSound } from "./sound-mix.ts"
import type { SoundReading } from "./sound-reading.ts"

/** One sound of one file, at its place in the film, and how its file is read. */
export type FilmSound = PlacedSound & SoundPlace & { readonly reading: SoundReading }

/** One reading of a sound from its file's beginning towards its end, which gives several places of the film. */
export interface SoundPass extends SoundPlace {
  readonly reading: SoundReading
  readonly sounds: readonly FilmSound[]
}

const PARTS = 1_000_000
/** Reading on over more than this takes longer than beginning anew behind it. */
const MOST_SKIPPED_MS = 30_000

/** What a sound's file has played when the sound ends. */
export function fileEndMs({ fromMs, toMs, fileFromMs, clockPpm }: PlacedSound): number {
  return fileFromMs + (toMs - fromMs) * (1 + clockPpm / PARTS)
}

/** Reads the sounds of a lane with as few passes as it can: a new one begins only where the film goes back in time, far ahead, or on to another sound. */
export function soundPasses(lane: readonly FilmSound[]): SoundPass[] {
  const passes: (Omit<SoundPass, "sounds"> & { readonly sounds: FilmSound[] })[] = []
  for (const sound of lane) {
    const { path, kind, track, reading, fileFromMs } = sound
    const pass = passes.at(-1)
    const last = pass?.sounds.at(-1)
    const skippedMs = last ? fileFromMs - fileEndMs(last) : 0
    if (pass?.path === path && pass.track === track && skippedMs >= 0 && skippedMs <= MOST_SKIPPED_MS) pass.sounds.push(sound)
    else passes.push({ path, kind, track, reading, sounds: [sound] })
  }
  return passes
}
