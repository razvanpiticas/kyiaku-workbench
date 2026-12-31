import { z } from "zod"

import { bytes, fingerprint, milliseconds } from "./editor-values.ts"

/** A file that the founder added. Its place on the computer never leaves Workbench. */
export const localRecordingSchema = z.object({
  id: z.uuid(),
  fingerprint,
  fileName: z.string().min(1),
  sizeBytes: bytes,
  lengthMs: milliseconds,
  width: z.int().positive(),
  height: z.int().positive(),
  frameRate: z.number().positive(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  isHdr: z.boolean(),
  /** The recording program ended before it could finish the file. */
  isCutOff: z.boolean(),
  soundTracks: z.array(z.object({ index: z.int().nonnegative(), name: z.string().min(1).nullable() })),
})
export type LocalRecording = z.infer<typeof localRecordingSchema>

const facts = { id: z.uuid(), fingerprint, fileName: z.string().min(1), sizeBytes: bytes }

/** How large it is seen isn't said: the page draws it, and finds out. */
export const localPictureSchema = z.object({ kind: z.literal("Picture"), ...facts })

/** A song or a short sound. */
export const localSoundSchema = z.object({ kind: z.literal("Sound"), ...facts, lengthMs: milliseconds, soundTracks: localRecordingSchema.shape.soundTracks })

/** Files that only the document of a scene reads. No media reader should guess what is in one. */
export const sceneFileKindSchema = z.enum(["Font", "Model", "Library", "Data"])
export type SceneFileKind = z.infer<typeof sceneFileKindSchema>
const sceneFileSchema = z.object({ kind: sceneFileKindSchema, ...facts })

/** A file of any kind that the founder added. */
export const localFileSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("Video"), ...localRecordingSchema.shape }), localPictureSchema, localSoundSchema, sceneFileSchema])
export type LocalFile = z.infer<typeof localFileSchema>

/** The largest file that a look holds. */
export const LOOK_FILE_MOST_BYTES = 50_000_000

/**
 * What stands in the address of a file of a look: `POST <media>/look-file?name=…&fingerprint=…&bytes=…`, with the file as the
 * body. It answers like a question, with the file as it is here now. Comes with the ability "looks".
 */
export const lookFileSchema = z.object({ name: z.string().min(1), fingerprint, bytes: z.coerce.number().int().positive().max(LOOK_FILE_MOST_BYTES) })

/** What the founder adds a file for. It decides which kinds are taken, and which files are offered again. */
export const fileUseSchema = z.enum(["Camera", "PictureOrClip", "Music", "ShortSound", "Voice", "SceneFile"])
export type FileUse = z.infer<typeof fileUseSchema>

/** Where a camera's file stands beside a recording. Its moment is `(t - startsLaterMs) * (1 + clockPpm / 1,000,000)`. */
export const lineUpSchema = z.discriminatedUnion("isLinedUp", [
  z.object({ isLinedUp: z.literal(true), startsLaterMs: z.int(), clockPpm: z.number() }),
  /** The two files share no sound. */
  z.object({ isLinedUp: z.literal(false) }),
])
export type LineUp = z.infer<typeof lineUpSchema>
