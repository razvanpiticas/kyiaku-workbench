import type { SoundPlace } from "./jobs.ts"
import type { LoudnessLine, PlacedSound } from "./sound-mix.ts"

/** One sound of one file, at its place in the film. */
export type FilmSound = PlacedSound & SoundPlace

/** One reading of a sound from its file's beginning towards its end, which gives several places of the film. */
export interface SoundPass extends SoundPlace {
  readonly sounds: readonly FilmSound[]
}

const PARTS = 1_000_000
/** A sound without lines of its own comes in and goes out over this, so that no join is heard as a click. */
const FADE_MS = 10

/** How much of a sound without lines of its own is heard. One that is too short to reach its full loudness turns back in its middle. */
export function fadesOf(fromMs: number, toMs: number): LoudnessLine {
  const fadeMs = Math.min(FADE_MS, (toMs - fromMs) / 2)
  const share = fadeMs / FADE_MS
  return [[fromMs, 0], [fromMs + fadeMs, share], [toMs - fadeMs, share], [toMs, 0]]
}

/** What a sound's file has played when the sound ends. */
export function fileEndMs({ fromMs, toMs, fileFromMs, clockPpm }: PlacedSound): number {
  return fileFromMs + (toMs - fromMs) * (1 + clockPpm / PARTS)
}

/** Reads the sounds of a lane with as few passes as it can: a new one begins only where the film goes back in time, or on to another sound. */
export function soundPasses(lane: readonly FilmSound[]): SoundPass[] {
  const passes: (SoundPlace & { readonly sounds: FilmSound[] })[] = []
  for (const sound of lane) {
    const { path, kind, track } = sound
    const pass = passes.at(-1)
    const last = pass?.sounds.at(-1)
    if (pass && last && pass.path === path && pass.track === track && fileEndMs(last) <= sound.fileFromMs) pass.sounds.push(sound)
    else passes.push({ path, kind, track, sounds: [sound] })
  }
  return passes
}
