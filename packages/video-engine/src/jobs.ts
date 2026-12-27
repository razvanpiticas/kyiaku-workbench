import { cleaningStrengthSchema, exportOrderSchema, heardPartSchema, lineUpSchema, localPictureSchema, localRecordingSchema, localSoundSchema } from "@workbench/contracts"
import { z } from "zod"

/** The files are chosen by the main process: the engine opens a file of the founder for reading only, and writes where it is told. */
const path = z.string().min(1)
const milliseconds = z.int().nonnegative()
const part = z.int().nonnegative()
const written = z.null()
/** A part of a film that was written: how large it is, and what its bytes are known by. */
const writtenPartSchema = z.object({ bytes: z.int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })
export type WrittenPart = z.infer<typeof writtenPartSchema>
/** Which part of a film is meant: a stretch of its pictures or a part of its sound, by its place in the order. */
const filmPart = { what: z.enum(["Picture", "Sound"]), index: z.int().nonnegative() }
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

/** Pictures of a recording as they lie in it, and what "pictures" wrote of that. */
const copiedSchema = z.object({ path, index: path, sets: path, fromPicture: z.int().nonnegative() })

/** One sound as the page orders it. */
const { shape: orderedSound } = exportOrderSchema.shape.sound.element

interface JobShape {
  readonly with: z.ZodType
  readonly value: z.ZodType
  /** What the job tells while it runs. Missing for one that only answers. */
  readonly news?: z.ZodType
  /** What it hears while it runs. Missing for one that needs only what it was ordered with. */
  readonly hears?: z.ZodType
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
  /**
   * Looks through all pictures of a recording: when each is shown, how large it is, and where a film can take a run of them as
   * they are. `file` gets that: all times in ms as `float64`, then all sizes as `uint32`, then a byte of marks for each, in the
   * order they are shown. `sets` gets what describes them. False when no film can take any, and then nothing is written.
   */
  pictures: { with: z.object({ path, file: path, sets: path }), value: z.boolean() },
  /**
   * Writes one stretch of an export into `file` as H.264, from the pieces that come through the port beside the order until that
   * closes. One with another number of pictures than `frames`, or that a film can't take beside others, is refused.
   */
  stretch: {
    with: z.object({
      file: path, pictures: exportOrderSchema.pick({ width: true, height: true, frameRate: true }), frames: z.int().positive(),
      /** H.264 with its marks between the pictures, or whole pictures in NV12, one for each piece. Whoever encodes those can let the other programs go first. */
      comesAs: z.discriminatedUnion("kind", [z.object({ kind: z.literal("Encoded") }), z.object({ kind: z.literal("Pictures"), bitsPerSecond: z.int().positive(), givesWay: z.boolean().optional() })]),
    }),
    value: writtenPartSchema,
  },
  /**
   * Writes what is heard in one part of a film into `file` as AAC. Its sounds stand by the part's own time: what comes before it has
   * times below 0. It also says how loud the part is: one value for each 100 ms, its energy as an ear weighs it, both sides added,
   * and the highest point of what was written, in dB. That is null when nothing is heard, and when the sounds are only put together.
   */
  soundPart: {
    with: z.object({
      sounds: z.array(soundPlaceSchema.extend({
        fromMs: z.number(), toMs: z.number(), fileFromMs: z.number(), clockPpm: z.number(), lines: orderedSound.lines.unwrap(),
      })),
      lengthMs: z.number().positive(),
      /** First all of it is made louder, then its peaks are held, and at last it is turned down a little. Null when the sounds are only put together. */
      loudness: z.object({ liftDb: z.number(), turnedDownDb: z.number().nonnegative() }).nullable(),
      file: path,
    }),
    value: writtenPartSchema.extend({ energy: z.array(z.number().nonnegative()), peakDb: z.number().nullable() }),
  },
  /**
   * Makes the finished file and its subtitles from its parts, in their order. It waits for each until it hears where that lies, so
   * it can begin while the others are still made. Of a part whose bytes are others, or that is gone, it says so and waits for it
   * anew.
   */
  film: {
    with: z.object({
      /**
       * How many pictures each stretch holds once it is drawn, and how many of them the film shows. Those of a copied one lie in a
       * recording, from one of its pictures on: it is drawn only when that doesn't give them, and then told as damaged.
       */
      pictures: z.array(z.object({ frames: z.int().positive(), uses: z.int().positive(), copied: copiedSchema.optional() })).min(1),
      /** How many parts its sound has. */
      sounds: z.int().positive(),
      video: path,
      /** Null when nobody speaks. */
      subtitles: z.object({ srt: path, vtt: path }).nullable(),
      frames: z.int().positive(),
      frameRate: exportOrderSchema.shape.frameRate,
      lines: exportOrderSchema.shape.lines,
    }),
    value: written,
    news: z.discriminatedUnion("kind", [
      /** So many bytes of its parts are in the file. */
      z.object({ kind: z.literal("Wrote"), bytes: z.int().nonnegative() }),
      /** In words that name no file, so that a log may repeat them. With how often it had heard by then that the sound comes anew: a part from before is not wanted any more. */
      z.object({ kind: z.literal("Damaged"), ...filmPart, why: z.string(), soundTry: z.int().nonnegative() }),
    ]),
    hears: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("There"), ...filmPart, file: path, sha256: writtenPartSchema.shape.sha256 }),
      /** All parts of the sound come anew, also those that were there. Said only while one of them is still missing. */
      z.object({ kind: z.literal("SoundAnew") }),
    ]),
  },
  /**
   * Looks at a file that "film" made: whether it has all of its pictures, each at its time, and as much sound, and whether it
   * holds at some places what lies there in what it was made of. When it doesn't, it names the places. None is named when that
   * is wrong which holds for all of it.
   */
  check: {
    with: z.object({
      video: path, frames: z.int().positive(), frameRate: exportOrderSchema.shape.frameRate,
      places: z.array(z.object({
        /** The number of a picture of the film, and how many follow it from the same place, with it. */
        picture: z.int().nonnegative(),
        count: z.int().positive(),
        /** A stretch that begins with it, or a recording. */
        from: z.discriminatedUnion("kind", [z.object({ kind: z.literal("Stretch"), file: path }), z.object({ kind: z.literal("Recording"), ...copiedSchema.omit({ sets: true }).shape })]),
        /** The part of the sound that is heard with it, and when that begins in the film. */
        sound: z.object({ file: path, startsMs: z.number().nonnegative() }),
      })),
    }),
    value: z.discriminatedUnion("isRight", [z.object({ isRight: z.literal(true) }), z.object({ isRight: z.literal(false), places: z.array(z.int().nonnegative()) })]),
  },
} as const satisfies Readonly<Record<string, JobShape>>

export type JobName = keyof typeof ENGINE_JOBS
export type JobInput<Name extends JobName> = z.output<(typeof ENGINE_JOBS)[Name]["with"]>
export type JobValue<Name extends JobName> = z.output<(typeof ENGINE_JOBS)[Name]["value"]>
export type JobNews<Name extends JobName> = (typeof ENGINE_JOBS)[Name] extends { readonly news: infer News extends z.ZodType } ? z.output<News> : never
export type JobHears<Name extends JobName> = (typeof ENGINE_JOBS)[Name] extends { readonly hears: infer Hears extends z.ZodType } ? z.output<Hears> : never

/** Checks what a job told. */
export function readNews<Name extends JobName>(name: Name, news: unknown): JobNews<Name> {
  const { news: expected }: JobShape = ENGINE_JOBS[name]
  if (!expected) throw new Error(`The job "${name}" tells nothing while it runs`)
  // The table pairs each name with its own schema, which TypeScript can't follow through a type parameter.
  return expected.parse(news) as JobNews<Name>
}

/** Checks what a job is told. */
export function readTold<Name extends JobName>(name: Name, told: unknown): JobHears<Name> {
  const { hears: expected }: JobShape = ENGINE_JOBS[name]
  if (!expected) throw new Error(`The job "${name}" hears nothing while it runs`)
  return expected.parse(told) as JobHears<Name>
}

/** What the main process sends. */
export type EngineOrder =
  | { readonly id: number, readonly do: JobName, readonly with: unknown }
  /** Tells a job something while it runs. */
  | { readonly id: number, readonly do: "tell", readonly with: unknown }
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
