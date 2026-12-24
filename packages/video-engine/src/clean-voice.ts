import { STEPS_FOR_A_DECIBEL, levelAt, type Levels } from "./loudness.ts"

/** What each strength does: which share of the noise's height goes, from 0 to 1 off sharp sounds, and how many times louder a quiet sentence may get. */
const STRENGTHS = {
  Light: { offNoise: 0.5, offSharpSounds: 0.2, largestGain: 2 },
  Medium: { offNoise: 0.8, offSharpSounds: 0.35, largestGain: 4 },
  Strong: { offNoise: 1, offSharpSounds: 0.5, largestGain: 6 },
} as const

export type CleaningStrength = keyof typeof STRENGTHS

/** The model that knows a voice from noise. It lies under this name in the folder in which ffmpeg runs, because a path would need marks that ffmpeg reads otherwise. */
export const VOICE_MODEL_FILE = "voice.rnnn"
/** The model works at this rate only, and gives its sound this many values late. */
const RATE = 48_000
const MODEL_DELAY = 480
/** Under this there is rumble, and no voice. */
const LOWEST_HZ = 80
/** The model leaves this share of the noise's height, or less. */
const LEAST_LEFT = 0.2
/** The loudness is evened out over 5 pieces of 250 ms, towards this mean and never over this value. */
const EVENED = "f=250:g=5:r=0.1:p=0.7"

/** What ffmpeg does to a voice. A sample's place stays its time in the recording. */
export function cleaningFilter(strength: CleaningStrength, levels: Levels): string {
  const { offNoise, offSharpSounds, largestGain } = STRENGTHS[strength]
  return [
    `aresample=${RATE}:async=1:first_pts=0`, `apad=pad_len=${MODEL_DELAY}`,
    `highpass=f=${LOWEST_HZ}`, `arnndn=m=${VOICE_MODEL_FILE}:mix=${offNoise}`, `atrim=start_sample=${MODEL_DELAY}`, "asetpts=PTS-STARTPTS",
    `deesser=i=${offSharpSounds}`, `dynaudnorm=${EVENED}:m=${largestGain}:t=${(noiseOf(levels) * leftOf(offNoise)).toFixed(6)}`,
  ].join(",")
}

/** How much of the noise's height is still there. Only what is louder than that is made louder, so what is quiet between the words stays quiet. */
function leftOf(offNoise: number): number {
  return 1 - offNoise * (1 - LEAST_LEFT)
}

/** The highest value of the recording's quiet tenth. */
function noiseOf(levels: Levels): number {
  const quietTenth = Uint8Array.from(levels).sort()[Math.floor(levels.length / 10)]
  if (quietTenth === undefined) throw new Error("A sound without a length can't be cleaned")
  return 10 ** ((quietTenth - levelAt(0)) / STEPS_FOR_A_DECIBEL / 20)
}
