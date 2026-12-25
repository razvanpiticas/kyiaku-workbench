import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import type { CleaningStrength } from "@workbench/contracts"

import type { JobInput } from "./jobs.ts"
import { LEVEL_MS, STEPS_FOR_A_DECIBEL, levelAt, type Levels } from "./loudness.ts"
import { opened } from "./open-recording.ts"
import { hearProgress, SAYS_PROGRESS } from "./progress.ts"
import { RunningProgram } from "./running-program.ts"
import { atItsTime } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"
import { voiceModel } from "./voice-model.ts"

/**
 * What each strength does: which share of the noise's height goes, from 0 to 1 off sharp sounds, and how many times louder a quiet
 * sentence may get. Whoever changes how a cleaned voice sounds raises `CLEANING_RULE` in `recording-cache.ts`.
 */
const STRENGTHS = {
  Light: { offNoise: 0.5, offSharpSounds: 0.2, largestGain: 2 },
  Medium: { offNoise: 0.8, offSharpSounds: 0.35, largestGain: 4 },
  Strong: { offNoise: 1, offSharpSounds: 0.5, largestGain: 6 },
} as const satisfies Readonly<Record<CleaningStrength, object>>

/** Beside the finished voice. What lies in here isn't whole. */
const CLEANING_FOLDER = "cleaning"
/** The model that knows a voice from noise. It lies under this name in the folder in which ffmpeg runs, because a path would need marks that ffmpeg reads otherwise. */
const VOICE_MODEL_FILE = "voice.rnnn"
/** The model works at this rate only, and gives its sound this many values late. */
const RATE = 48_000
const MODEL_DELAY = 480
/** Under this there is rumble, and no voice. */
const LOWEST_HZ = 80
/** The model leaves this share of the noise's height, or less. */
const LEAST_LEFT = 0.2
/** No fan is even: its loud moments are up to this many times as high as its quiet ones. */
const UNEVEN = 2
/** What no voice reaches is made quieter within milliseconds, and let go of slowly, so that the ends of words stay. The louder of two channels decides for both. */
const HELD_DOWN = "ratio=4:attack=5:link=maximum"
/** ffmpeg takes no threshold over full scale. */
const FULL_SCALE = 1
/** Between the words the sound is first made as much quieter as evening out can make it louder there, and then this many times its height. */
const LEFT_BETWEEN_WORDS = 0.7
/**
 * The loudness is evened out over 5 pieces of 250 ms, towards this mean and never over this value. The filter has a threshold of its
 * own, but takes a piece under it for silence that belongs to its neighbours too, and so swallows the ends of words.
 */
const EVENED = "f=250:g=5:r=0.1:p=0.7"

/** Writes one sound of a recording with a clean voice, without loss as FLAC in Matroska, in which a page can begin anywhere. The file is there once all of it is. */
export async function cleanVoice({ path, track, strength, levels: levelsFile, file }: JobInput<"clean">, tools: Tools, signal: AbortSignal, onShare: (share: number) => void): Promise<void> {
  const levels = await readFile(levelsFile)
  const folder = join(dirname(file), CLEANING_FOLDER)
  const made = join(folder, basename(file))
  // What a run left behind that was killed.
  await rm(folder, { recursive: true, force: true })
  await mkdir(folder, { recursive: true })
  try {
    await writeFile(join(folder, VOICE_MODEL_FILE), voiceModel())
    const program = new RunningProgram({
      file: tools.ffmpeg, folder, givesWay: true,
      args: ["-v", "error", "-y", ...SAYS_PROGRESS, "-copyts", ...opened(path), "-map", `0:a:${track}`, "-af", cleaningFilter(strength, levels), "-ar", String(RATE), "-c:a", "flac", "-f", "matroska", made],
    }, signal)
    hearProgress(program, levels.length * LEVEL_MS, onShare)
    await program.finish()
    await rename(made, file)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** What ffmpeg does to a voice. A sample's place stays its time in the recording. */
function cleaningFilter(strength: CleaningStrength, levels: Levels): string {
  const { offNoise, offSharpSounds, largestGain } = STRENGTHS[strength]
  return [
    `aresample=${RATE}:${atItsTime("Recording")}`, `apad=pad_len=${MODEL_DELAY}`,
    `highpass=f=${LOWEST_HZ}`, `arnndn=m=${VOICE_MODEL_FILE}:mix=${offNoise}`, `atrim=start_sample=${MODEL_DELAY}`, "asetpts=PTS-STARTPTS",
    `agate=threshold=${Math.min(FULL_SCALE, noiseOf(levels) * leftOf(offNoise) * UNEVEN).toFixed(6)}:range=${(LEFT_BETWEEN_WORDS / largestGain).toFixed(6)}:${HELD_DOWN}`,
    `deesser=i=${offSharpSounds}`, `dynaudnorm=${EVENED}:m=${largestGain}`,
  ].join(",")
}

/** How much of the noise's height the model leaves in the sound. */
function leftOf(offNoise: number): number {
  return 1 - offNoise * (1 - LEAST_LEFT)
}

/** The highest value of the recording's quiet tenth. */
function noiseOf(levels: Levels): number {
  const quietTenth = Uint8Array.from(levels).sort()[Math.floor(levels.length / 10)]
  if (quietTenth === undefined) throw new Error("A sound without a length can't be cleaned")
  return 10 ** ((quietTenth - levelAt(0)) / STEPS_FOR_A_DECIBEL / 20)
}
