import { z } from "zod"

import { fingerprint, milliseconds } from "./editor-values.ts"

/** Between points a positive bend moves early, a negative bend late. */
const bend = z.number().min(-1).max(1)
const share = z.number().nonnegative()
export const loudnessLineSchema = z.array(z.union([
  z.tuple([z.number(), share]), z.tuple([z.number(), share, bend]),
])).min(1)

/** A run of a clip can begin halfway through a curve, so earlier points have a negative offset from the run. */
const changing = z.union([
  z.number(),
  z.object({ over: z.array(z.object({ atMs: z.number(), value: z.number(), bend })).min(1) }),
])

export const orderedEffectSchema = z.object({
  kind: z.enum(["LowPass", "HighPass", "BandPass", "LowShelf", "HighShelf", "Gain", "Compressor", "SoftLimiter", "HardLimiter", "Gate", "Saturation", "CoarseSound", "Echo", "Room", "Chorus", "Phaser", "Pitch"]),
  values: z.record(z.string(), changing),
}).refine(({ values }) => {
  const again = values["again"]
  return again === undefined || (typeof again === "number" ? again >= 0 && again < 1 : again.over.every(({ value }) => value >= 0 && value < 1))
}, "An echo must get quieter on each return")

export const effectsSchema = z.array(orderedEffectSchema)
export const groupsSchema = z.record(z.string().min(1), z.object({ share, effects: effectsSchema }))

/** A sound made for one clip, cut and played in its own time. */
export const madeAsSchema = z.object({
  speed: z.array(z.object({ atMs: milliseconds, percent: z.number(), bend })),
  lengthMs: z.int().positive(),
  semitones: changing,
  clipFromMs: milliseconds.optional(),
  isLooped: z.boolean().optional(),
})
export type MadeAs = z.infer<typeof madeAsSchema>

/** How strongly a voice is cleaned. */
export const cleaningStrengthSchema = z.enum(["Light", "Medium", "Strong"])
export type CleaningStrength = z.infer<typeof cleaningStrengthSchema>

/** One sound of one file, in the film from `atMs` on for `endMs - startMs`. At `atMs` the file stands at `startMs`. */
export const orderedSoundSchema = z.object({
  /** The file's id, whatever kind it is. */
  recording: z.uuid(),
  track: z.int().nonnegative(),
  startMs: milliseconds,
  endMs: milliseconds,
  atMs: milliseconds,
  /** The voice in this sound was cleaned so strongly. */
  cleaned: cleaningStrengthSchema.optional(),
  /** Comes with a voice that is still being cleaned: nobody knows yet how loud it will be, so its lines go by this, how loud it was recorded. */
  recordedLufs: z.number().optional(),
  /** How many parts in a million the file's clock runs faster than the film's. */
  clockPpm: z.number().optional(),
  /** Every line counts, all multiplied. Without them the sound comes in and goes out over 10 ms. */
  lines: z.array(loudnessLineSchema).optional(),
  made: fingerprint.optional(),
  effects: effectsSchema.optional(),
  group: z.string().min(1).optional(),
  isOnlyWhereVoiceIs: loudnessLineSchema.optional(),
})

const measuring = z.object({ share: z.number().min(0).max(1) })
export const SOUND_QUESTIONS = {
  "sounds.measure": {
    ability: "mix",
    with: z.object({ id: z.uuid(), what: z.enum(["Bands", "Beats"]), track: z.int().nonnegative().optional(), made: fingerprint.optional(), cleaned: cleaningStrengthSchema.optional() }),
    value: measuring,
  },
  "sounds.make": {
    ability: "mix",
    with: z.object({ id: z.uuid(), track: z.int().nonnegative(), as: madeAsSchema, cleaned: cleaningStrengthSchema.optional() }),
    value: measuring.extend({ key: fingerprint }),
  },
} as const
