import type { FileUse, LocalFile as AnsweredFile, SceneFileKind } from "@workbench/contracts"

import type { PictureFacts, RecordingFacts, SoundFacts, VideoEngine } from "./video-engine.ts"

/** What the engine reads of each kind of file. */
interface FactsOf extends Record<SceneFileKind, PictureFacts> {
  /** Any video: what the founder recorded, a camera's file, or a clip. */
  readonly Recording: RecordingFacts
  readonly Picture: PictureFacts
  /** Music, or a short sound. */
  readonly Sound: SoundFacts
}
export type LocalFileKind = keyof FactsOf

/** A file on this computer, as it was read. */
export interface ReadFile<Kind extends LocalFileKind> {
  readonly kind: Kind
  readonly name: string
  readonly path: string
  /** When the file last changed, by the computer's own clock. */
  readonly changedAtMs: number
  readonly facts: FactsOf[Kind]
}

/** A file that the founder added. Its path stays in here and in the engine. */
interface FileOfKind<Kind extends LocalFileKind> extends ReadFile<Kind> {
  readonly id: string
  /** Present only on a private copy made by an agent. Undo may still need it until the last project goes. */
  readonly madeFor?: readonly string[] | undefined
  /** When it was last put into a video, for each thing it was used for. */
  readonly usedAtMs?: Partial<Record<FileUse, number>>
}
export type RecordingFile = FileOfKind<"Recording">
export type SoundFile = FileOfKind<"Sound">
/** A file that can have sounds. */
export type HeardFile = RecordingFile | SoundFile
export type LocalFile = { [Kind in LocalFileKind]: FileOfKind<Kind> }[LocalFileKind]
export type ReadSceneFile = { [Kind in LocalFileKind]: ReadFile<Kind> }[LocalFileKind]

/** To a page every recording is a video: only the founder knows what it was made for. */
interface AnsweredAs extends Record<SceneFileKind, Extract<AnsweredFile, { kind: SceneFileKind }>> {
  readonly Recording: Extract<AnsweredFile, { kind: "Video" }>
  readonly Picture: Extract<AnsweredFile, { kind: "Picture" }>
  readonly Sound: Extract<AnsweredFile, { kind: "Sound" }>
}
/** One of these kinds as a page hears of it. It holds no path. */
export type Answered<Kind extends LocalFileKind> = AnsweredAs[Kind]

/** Reads what a file of a kind is. Rejects with `UnusableRecording` when the file is the reason. */
export type FileReader = Pick<VideoEngine, "read" | "readPicture" | "readSound">

interface FileKind<Kind extends LocalFileKind> {
  /** Without their dot. The founder's file is taken for this kind when its name ends in one. */
  readonly endings: readonly string[]
  readonly read: (engine: FileReader, path: string, bytes: () => Promise<PictureFacts>) => Promise<FactsOf[Kind]>
  /** Whether a page hears what lies in its place once that is another one. Of a file with a length, the cuts might not fit any more. */
  readonly followsItsPlace: boolean
}

/** Files that a scene opens itself need only their size and fingerprint. */
const rawFile = (_engine: FileReader, _path: string, bytes: () => Promise<PictureFacts>) => bytes()

/** A new kind of file is one row here. */
export const FILE_KINDS = {
  Recording: { endings: ["mp4", "mov", "mkv", "webm"], read: (engine, path) => engine.read(path), followsItsPlace: false },
  Picture: { endings: ["png", "jpg", "jpeg", "webp", "svg", "gif", "apng", "avif"], read: (engine, path) => engine.readPicture(path), followsItsPlace: true },
  Sound: { endings: ["mp3", "wav", "m4a", "ogg", "flac"], read: (engine, path) => engine.readSound(path), followsItsPlace: false },
  Font: { endings: ["ttf", "otf", "woff", "woff2"], read: rawFile, followsItsPlace: false },
  Model: { endings: ["glb", "gltf", "obj", "usdz", "hdr", "exr", "ktx2"], read: rawFile, followsItsPlace: false },
  Library: { endings: ["js", "mjs", "cjs", "wasm"], read: rawFile, followsItsPlace: false },
  Data: { endings: ["json", "cube", "csv", "bin"], read: rawFile, followsItsPlace: false },
} as const satisfies { readonly [Kind in LocalFileKind]: FileKind<Kind> }

export type FileEnding = (typeof FILE_KINDS)[LocalFileKind]["endings"][number]

/** Which kinds the founder may give for each use. What is dropped on a project may be of any. */
export const KINDS_FOR: Readonly<Record<FileUse | "Anything", readonly LocalFileKind[]>> = {
  Camera: ["Recording"],
  PictureOrClip: ["Picture", "Recording"],
  Music: ["Sound"],
  ShortSound: ["Sound"],
  Voice: ["Sound"],
  SceneFile: ["Recording", "Picture", "Sound", "Font", "Model", "Library", "Data"],
  Anything: ["Picture", "Recording", "Sound"],
}

/** The kind that a file's name says it is, among some. */
export function kindOf<Kind extends LocalFileKind>(name: string, among: readonly Kind[]): Kind | undefined {
  return among.find(kind => FILE_KINDS[kind].endings.some(ending => name.toLowerCase().endsWith(`.${ending}`))) ?? among.find(kind => kind === "Data")
}
