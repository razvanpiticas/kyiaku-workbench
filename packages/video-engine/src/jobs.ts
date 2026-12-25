import { cleaningStrengthSchema, exportOrderSchema, heardPartSchema, lineUpSchema, localPictureSchema, localRecordingSchema, localSoundSchema } from "@workbench/contracts"
import { z } from "zod"

/** The files are chosen by the main process: the engine opens a file of the founder for reading only, and writes where it is told. */
const path = z.string().min(1)
const milliseconds = z.int().nonnegative()
const part = z.int().nonnegative()
const written = z.null()
/** One sound of a file, and how the file is opened: as a video, or as a song. */
const soundPlaceSchema = z.object({ path, kind: z.enum(["Recording", "Sound"]), track: z.int().nonnegative() })
export type SoundPlace = z.infer<typeof soundPlaceSchema>

/** What the engine reads from a recording. */
export const recordingFactsSchema = localRecordingSchema.omit({ id: true, fileName: true })
export type RecordingFacts = z.infer<typeof recordingFactsSchema>

/** What it reads from a picture. */
export const pictureFactsSchema = localPictureSchema.omit({ kind: true, id: true, fileName: true })
export type PictureFacts = z.infer<typeof pictureFactsSchema>

/** What it reads from a song or a short sound. */
export const soundFactsSchema = localSoundSchema.omit({ kind: true, id: true, fileName: true })
export type SoundFacts = z.infer<typeof soundFactsSchema>

interface JobShape {
  readonly with: z.ZodType
  readonly value: z.ZodType
  /** What the job tells while it runs. Missing for one that only answers. */
  readonly news?: z.ZodType
}

/** Everything the engine does: what comes with each job, what it tells meanwhile, and what a good answer holds. */
export const ENGINE_JOBS = {
  read: { with: z.object({ path }), value: recordingFactsSchema },
  readPicture: { with: z.object({ path }), value: pictureFactsSchema },
  readSound: { with: z.object({ path }), value: soundFactsSchema },
  /** One byte for each 10 ms of one sound, in `file`. */
  levels: { with: soundPlaceSchema.extend({ file: path }), value: written },
  /** One `float32` for each 100 ms of one sound, in `file`: its energy as an ear weighs it, both sides added. */
  loudness: { with: soundPlaceSchema.extend({ file: path }), value: written },
  /** How loud all of one sound is, in LUFS. Null for one in which nothing is heard. */
  lufs: { with: soundPlaceSchema, value: z.number().nullable() },
  /** Writes one sound of a recording into `file` with a clean voice, by its `levels`. Tells which share of it is done. Every other program goes first. */
  clean: { with: z.object({ path, track: z.int().nonnegative(), strength: cleaningStrengthSchema, levels: path, file: path }), value: written, news: z.number().min(0).max(1) },
  /** Writes a song that no page can decode into `file` as one that every page can. False when pages read the song itself, and nothing is written. */
  readable: { with: z.object({ path, file: path }), value: z.boolean() },
  /** One sound as the speech model wants it, in `heard`. Its loudness comes from the same reading, unless that is there already. */
  sound: { with: z.object({ path, track: z.int().nonnegative(), heard: path, levels: path.nullable() }), value: written },
  /** Writes down what is said, part by part, from what "sound" wrote. Begins after the part `after`: minus one for all of them. */
  listen: {
    with: z.object({ levels: path, heard: path, lengthMs: milliseconds, language: z.string().min(2), after: z.int().min(-1) }),
    value: written, news: heardPartSchema,
  },
  /** Finds where a camera's file stands beside a recording, whose sounds are listened to in this order until one is in both. */
  lineUp: { with: z.object({ recording: z.object({ path, tracks: z.array(z.int().nonnegative()).min(1) }), camera: z.object({ path, track: z.int().nonnegative() }) }), value: lineUpSchema },
  /** A small picture of one moment as a JPEG, in `file`. */
  still: { with: z.object({ path, atMs: milliseconds, isHdr: z.boolean(), file: path }), value: written },
  /** Copies the parts from one up to another into `folder`, and tells each as soon as it can be read. It can let the other programs go first. */
  copy: {
    with: z.object({ path, kind: z.enum(["Play", "Full"]), isHdr: z.boolean(), folder: path, fromPart: part, untilPart: part, givesWay: z.boolean() }),
    value: written, news: part,
  },
  /** Writes one stretch of an export into `file`, from the pieces that come through the port beside the order until that closes. */
  stretch: {
    with: z.object({
      file: path, pictures: exportOrderSchema.pick({ width: true, height: true, frameRate: true }),
      /** H.264 with its marks between the pictures, or whole pictures in NV12, one for each piece. */
      comesAs: z.discriminatedUnion("kind", [z.object({ kind: z.literal("Encoded") }), z.object({ kind: z.literal("Pictures"), bitsPerSecond: z.int().positive() })]),
    }),
    value: written,
  },
  /** Makes the finished file from the stretches, with its sound and its subtitles, and tells which share of that is done. */
  finish: {
    with: z.object({
      stretches: z.array(path).min(1), video: path,
      /** Null when nobody speaks. */
      subtitles: z.object({ srt: path, vtt: path }).nullable(),
      lengthMs: z.number().positive(),
      /** How many pictures the film has. A file with more or fewer is refused. */
      frames: z.int().positive(),
      sound: z.array(exportOrderSchema.shape.sound.element.omit({ recording: true, track: true, cleaned: true, recordedLufs: true }).extend(soundPlaceSchema.shape)),
      loudness: exportOrderSchema.shape.loudness,
      lines: exportOrderSchema.shape.lines,
    }),
    value: written, news: z.number().min(0).max(1),
  },
} as const satisfies Readonly<Record<string, JobShape>>

export type JobName = keyof typeof ENGINE_JOBS
export type JobInput<Name extends JobName> = z.output<(typeof ENGINE_JOBS)[Name]["with"]>
export type JobValue<Name extends JobName> = z.output<(typeof ENGINE_JOBS)[Name]["value"]>
export type JobNews<Name extends JobName> = (typeof ENGINE_JOBS)[Name] extends { readonly news: infer News extends z.ZodType } ? z.output<News> : never

/** Checks what a job told. */
export function readNews<Name extends JobName>(name: Name, news: unknown): JobNews<Name> {
  const { news: expected }: JobShape = ENGINE_JOBS[name]
  if (!expected) throw new Error(`The job "${name}" tells nothing while it runs`)
  // The table pairs each name with its own schema, which TypeScript can't follow through a type parameter.
  return expected.parse(news) as JobNews<Name>
}

/** What the main process sends. */
export type EngineOrder =
  | { readonly id: number, readonly do: JobName, readonly with: unknown }
  /** Ends one job with its programs. It then answers that it failed. */
  | { readonly id: number, readonly do: "stop" }
  /** Ends every program that the engine started, and then the engine. */
  | { readonly do: "leave" }

/** Why a file can't be used. The words for the founder are the page's. */
export const FILE_PROBLEMS = ["NoPicture", "CantBeRead"] as const
export type FileProblem = (typeof FILE_PROBLEMS)[number]

export const engineAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("news"), id: z.int(), news: z.unknown() }),
  z.object({ kind: z.literal("done"), id: z.int(), value: z.unknown() }),
  z.object({ kind: z.literal("refused"), id: z.int(), problem: z.enum(FILE_PROBLEMS) }),
  /** Nothing more fits on the disk that the job wrote to. */
  z.object({ kind: z.literal("full"), id: z.int() }),
  /** The reason is for the log. It can hold a path, so it never reaches a page. */
  z.object({ kind: z.literal("failed"), id: z.int(), reason: z.string() }),
])
export type EngineAnswer = z.infer<typeof engineAnswerSchema>
