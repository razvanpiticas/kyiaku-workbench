import { z } from "zod"

import { effectsSchema, groupsSchema, orderedSoundSchema } from "./editor-sound.ts"
import { bytes, fingerprint, milliseconds } from "./editor-values.ts"

const frame = z.int().nonnegative()
const changedSeconds = z.int().nonnegative().nullable().optional()
export const exportKindSchema = z.enum(["Mp4", "Mov", "WebM", "Gif", "Pictures"])
export type ExportKind = z.infer<typeof exportKindSchema>
export const encodingSchema = z.enum(["Mp4", "Mp4FullColour", "Mp4Hdr", "Mov", "WebM", "Gif", "Pictures"])
export type Encoding = z.infer<typeof encodingSchema>
export const pictureFormSchema = z.enum(["Nv12", "I444", "Bgra", "I420P10"])
export type PictureForm = z.infer<typeof pictureFormSchema>
export const pictureInformationSchema = z.object({
  form: pictureFormSchema, isSeeThrough: z.boolean(),
  maxCll: z.int().nonnegative().max(65_535).optional(), maxFall: z.int().nonnegative().max(65_535).optional(),
})
const frameSpan = z.object({ fromFrame: frame, toFrame: frame })
const row = z.object({ group: z.uuid(), name: z.string(), number: z.int().positive(), of: z.int().positive() })
const rowFailed = row.omit({ of: true }).extend({ why: z.string(), file: z.string().nullable() })
const reached = row.omit({ group: true })
export const requestedPartSchema = z.union([z.object({ fromMs: milliseconds, toMs: milliseconds }), z.object({ elementId: z.uuid() })])
export const rowsSchema = z.array(z.record(z.string(), z.json())).min(1)
export const rowValuesSchema = z.record(z.string(), z.json())

/** What the encoder expects from a page for each kind of file. */
export const FILE_ENCODINGS = {
  Mp4: { form: "Nv12", ending: ".mp4", sound: true, bytesPerSecond: 650_000 },
  Mp4FullColour: { form: "I444", ending: ".mp4", sound: true, bytesPerSecond: 1_300_000 },
  Mp4Hdr: { form: "I420P10", ending: ".mp4", sound: true, bytesPerSecond: 650_000 },
  Mov: { form: "Bgra", ending: ".mov", sound: true, bytesPerSecond: 40_300_000 },
  WebM: { form: "Bgra", ending: ".webm", sound: true, bytesPerSecond: 455_000 },
  Gif: { form: "Bgra", ending: ".gif", sound: false, bytesPerSecond: 2_925_000 },
  Pictures: { form: "Bgra", ending: "", sound: false, bytesPerSecond: 35_750_000 },
} as const satisfies Record<Encoding, { form: PictureForm, ending: string, sound: boolean, bytesPerSecond: number }>

export function encodingOf({ kind = "Mp4", isFullColour, isHdr }: Pick<ExportOrder, "kind" | "isFullColour" | "isHdr">): Encoding {
  return kind === "Mp4" ? isHdr ? "Mp4Hdr" : isFullColour ? "Mp4FullColour" : "Mp4" : kind
}

export const fileLimitSchema = z.object({
  kind: exportKindSchema, width: z.int().positive(), height: z.int().positive(), frameRate: z.number().positive(),
  isFullColour: z.boolean(), isHdr: z.boolean(),
})
export type FileLimit = z.infer<typeof fileLimitSchema>

export function fitsFormat(order: FileLimit): boolean {
  const { kind, width, height, frameRate, isFullColour, isHdr } = order
  if (isHdr && isFullColour || kind !== "Mp4" && (isHdr || isFullColour)) return false
  if (kind === "Gif") return frameRate <= 50 && width <= 65_535 && height <= 65_535
  if (kind === "Mov") return width <= 8_192 && height <= 8_192
  if (kind !== "Mp4") return true
  if (!isFullColour && (width % 2 || height % 2)) return false
  if (isHdr) return true
  const squares = Math.ceil(width / 16) * Math.ceil(height / 16)
  return squares <= 139_264 && squares * frameRate <= 16_711_680
}

/** A folder of the computer. The page gets its name, never its path. */
export const exportFolderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  freeBytes: bytes,
  canSave: z.boolean(),
  takenNames: z.array(z.string()),
  /** Seconds of film that one second of the last export here made. */
  speed: z.number().positive().nullable(),
})
export type ExportFolder = z.infer<typeof exportFolderSchema>

export const exportSizeSchema = z.enum(["AsRecorded", "Hd720", "Hd1080", "Hd1440", "Uhd4k", "Uhd8k"])
export type ExportSize = z.infer<typeof exportSizeSchema>

/** Twice what the largest picture that YouTube takes needs. */
const MOST_BITS_PER_SECOND = 500_000_000

/** The most letters that the name of a file gets which Workbench writes. */
export const FILE_NAME_LENGTH = 120
const REFUSED_LETTERS = /[\\/:*?"<>|]/
/** Windows keeps these for devices, also with an ending behind them. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i
/** Below the space, in every system's file names, stands nothing that a person typed. */
const hasControlLetters = (name: string) => [...name].some(letter => (letter.codePointAt(0) ?? 0) < 0x20)

/** A video's name without folder and ending. The page checks it too, for the words it shows. */
export const fileNameSchema = z.string().min(1).max(FILE_NAME_LENGTH).refine(
  name => !REFUSED_LETTERS.test(name) && !hasControlLetters(name) && !RESERVED_NAMES.test(name) && !/^[. ]|[. ]$/.test(name),
  "This name can't be a file's name",
)

/** One stretch of the film that is drawn and encoded in one go, always from a whole picture on. */
export const orderedStretchSchema = z.object({
  /** The film's pictures that it gives. */
  fromFrame: frame,
  toFrame: frame,
  /** What it shows: SHA-256 of everything that decides its picture. Workbench keeps it by that. Without it it is drawn, kept nowhere and asked for by the event `stretch`, as an older page expects. */
  key: fingerprint.optional(),
  /** How many pictures are drawn for it, with those that may be left out where a run of the recording ends. */
  frames: z.int().positive().optional(),
  /** The same pictures as they lie in this file. Workbench may take them from there. */
  copied: z.object({ recording: z.uuid(), fromPicture: frame }).optional(),
})

export const exportOrderSchema = z.object({
  kind: exportKindSchema.optional(),
  pictures: pictureInformationSchema.optional(),
  isFullColour: z.boolean().optional(),
  isHdr: z.boolean().optional(),
  part: frameSpan.nullable().optional(),
  partInWords: z.string().nullable().optional(),
  scenes: z.array(frameSpan.extend({ name: z.string(), msAPicture: z.number().nonnegative().nullable() })).optional(),
  row: row.nullable().optional(),
  goesOn: z.uuid().nullable().optional(),
  moreToCome: z.boolean().optional(),
  id: z.uuid(),
  projectId: z.uuid(),
  fileName: fileNameSchema,
  /** The id of an `ExportFolder`. */
  folder: z.string().min(1),
  whenTaken: z.enum(["KeepBoth", "Replace"]),
  size: exportSizeSchema,
  width: z.int().positive(),
  height: z.int().positive(),
  frameRate: z.number().positive(),
  /** Whoever encodes, on the video chip or not, gives a second of the film this much. */
  bitsPerSecond: z.int().positive().max(MOST_BITS_PER_SECOND),
  filmVersion: z.int().nonnegative(),
  frames: z.int().positive(),
  stretches: z.array(orderedStretchSchema).min(1),
  sound: z.array(orderedSoundSchema),
  /** When exporting a part, sound and effects keep the full film's time. */
  soundFromMs: z.number().nonnegative().optional(),
  groups: groupsSchema.optional(),
  effects: effectsSchema.optional(),
  /** How much louder the whole film gets, and what the finished file has to measure. Without it the sounds are only put together. */
  loudness: z.object({ liftDb: z.number(), lufs: z.number(), peakDb: z.number() }).optional(),
  /** Everything that the film shows or plays, by the files' ids. */
  files: z.array(z.uuid()).optional(),
  lines: z.array(z.object({ startMs: milliseconds, endMs: milliseconds, text: z.string().min(1) })),
  changedSeconds,
})
export type ExportOrder = z.infer<typeof exportOrderSchema>

/** An export whose stretches have no keys stands here once all its pictures are made. The page tells by it that only the sound is missing, and says when that waits for a clean voice. Of the others `waitsFor` says it. */
export const PICTURES_DONE_PERCENT = 90

export const videoExportSchema = z.object({
  kind: exportKindSchema.optional(),
  atScene: reached.nullable().optional(),
  reached: reached.nullable().optional(),
  /** An active export became a stopped one when Workbench ended. */
  wasClosed: z.boolean().optional(),
  /** Clearing the finished parts removed pictures this stopped export was keeping. */
  partsWereCleared: z.boolean().optional(),
  partInWords: z.string().nullable().optional(),
  rows: row.extend({ failed: z.array(rowFailed.omit({ group: true })) }).nullable().optional(),
  id: z.uuid(),
  projectId: z.uuid(),
  fileName: z.string().min(1),
  folder: z.string().min(1),
  size: exportSizeSchema,
  status: z.enum(["Waiting", "Running", "Completed", "Failed", "Cancelled", "Stopped"]),
  percentDone: z.number().min(0).max(100),
  secondsLeft: z.int().nonnegative().nullable(),
  tookSeconds: z.int().nonnegative().nullable(),
  sizeBytes: bytes,
  missingBytes: bytes.nullable(),
  failure: z.enum(["DiskFull", "FolderRefused"]).nullable(),
  startedAtUtc: z.iso.datetime(),
  filmVersion: z.int().nonnegative(),
  whoAsked: z.enum(["Person", "Agent"]),
  /** Studio knows of it. */
  isReported: z.boolean(),
  /** The founder looked at how it ended. */
  isSeen: z.boolean(),
  /** As ordered. */
  changedSeconds,
  /** How many seconds of its picture were drawn for it, once it is done. */
  madeSeconds: z.number().nonnegative().optional(),
  /** All its pictures are done, and a voice is still being cleaned. */
  waitsFor: z.literal("Voice").nullable().optional(),
  /** The file came out wrong, so it is made once more. */
  isMadeAgain: z.boolean().optional(),
  /** It came out wrong twice. Comes with the status Failed and no failure, because an older page knows no other. */
  cameOutWrong: z.boolean().optional(),
})
export type VideoExport = z.infer<typeof videoExportSchema>

const done = z.null()
const oneExport = { ability: "exports", with: z.object({ id: z.uuid() }), value: videoExportSchema } as const
export const EXPORT_QUESTIONS = {
  "exports.add": {
    ability: "exports", with: z.object({ id: z.uuid(), stretches: z.array(orderedStretchSchema), sound: z.array(orderedSoundSchema), moreToCome: z.boolean().optional() }), value: done,
  },
  "exports.rowFailed": { ability: "exports", with: rowFailed, value: done },
  "exports.stop": oneExport,
  "exports.goOn": oneExport,
  "exports.drop": oneExport,
  "exports.limits": { ability: "exports", with: fileLimitSchema, value: z.object({ fits: z.boolean() }) },
  "pictures.save": {
    ability: "exports", with: z.object({ request: z.uuid(), projectId: z.uuid(), fileName: fileNameSchema, folder: z.string().min(1) }),
    value: z.object({ fileName: z.string(), folder: z.string(), sizeBytes: bytes }),
  },
} as const

export const EXPORT_EVENTS = [
  z.object({ kind: z.literal("exportAgain"), id: z.uuid(), projectId: z.uuid() }),
  z.object({
    kind: z.literal("agentExport"), projectId: z.uuid(), fileName: z.string().min(1).nullable(), size: exportSizeSchema.nullable(), request: z.string().min(1),
    fileKind: exportKindSchema.nullable().optional(), frameRate: z.number().positive().nullable().optional(),
    isFullColour: z.boolean().nullable().optional(), isHdr: z.boolean().nullable().optional(), part: requestedPartSchema.nullable().optional(),
    rows: rowsSchema.nullable().optional(), values: rowValuesSchema.nullable().optional(), nameBy: z.string().nullable().optional(),
  }),
] as const
