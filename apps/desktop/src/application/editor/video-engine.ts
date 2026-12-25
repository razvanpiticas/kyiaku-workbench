import type { ExportOrder, HeardPart, LineUp, LinkInput, LocalFile, LocalRecording, Problem } from "@workbench/contracts"

/** What a video file is, whatever it is called and wherever it lies. */
export type RecordingFacts = Omit<LocalRecording, "id" | "fileName">
/** What a picture is, and what a song or a short sound is. */
export type PictureFacts = Omit<Extract<LocalFile, { kind: "Picture" }>, "kind" | "id" | "fileName">
export type SoundFacts = Omit<Extract<LocalFile, { kind: "Sound" }>, "kind" | "id" | "fileName">

export interface ListenJob {
  readonly heard: string
  readonly levels: string
  readonly lengthMs: number
  /** A language's code, or "auto". */
  readonly language: string
  /** Minus one for every part. */
  readonly after: number
}

/** Two files of which one may have filmed what the other recorded. */
export interface LineUpJob {
  /** Its sounds are listened to in this order until one is in both files. */
  readonly recording: { readonly path: string, readonly tracks: number[] }
  readonly camera: { readonly path: string, readonly track: number }
}

export interface CopyJob {
  readonly path: string
  readonly kind: LinkInput<"copies.prepare">["kind"]
  readonly isHdr: boolean
  readonly folder: string
  readonly fromPart: number
  readonly untilPart: number
  /** Whether every other program goes first where the processor is short. */
  readonly givesWay: boolean
}

/** One stretch of an export, as its pictures come from the page. */
export interface StretchJob {
  readonly file: string
  readonly pictures: Pick<ExportOrder, "width" | "height" | "frameRate">
}

/** The end of a way into the engine that is handed to the page. */
export interface PagePort {
  close(): void
}

/** Takes a stretch that the page encoded. */
export interface StretchTaker {
  /** Resolves when the engine has the piece. */
  give(piece: Uint8Array): Promise<void>
  /** Says that this was all of it. */
  end(): void
  /** Resolves when the file is whole. */
  readonly written: Promise<void>
}

/** Takes a stretch as whole pictures, which come straight from the page. */
export interface PictureTaker {
  readonly port: PagePort
  readonly written: Promise<void>
}

/** What makes the finished file out of the stretches. */
export interface FinishJob {
  readonly stretches: string[]
  readonly video: string
  /** Null when nobody speaks. */
  readonly subtitles: { readonly srt: string, readonly vtt: string } | null
  readonly lengthMs: number
  readonly frames: number
  readonly sound: { path: string, track: number, startMs: number, endMs: number, atMs: number }[]
  readonly lines: ExportOrder["lines"]
}

/** Reads and makes video files, apart from everything else that Workbench does. It opens a file of the founder for reading only. */
export interface VideoEngine {
  /** Rejects with `UnusableRecording` when the file is the reason. */
  read(path: string): Promise<RecordingFacts>
  /** The same for a picture. How large it is seen is for the page to say. */
  readPicture(path: string): Promise<PictureFacts>
  /** The same for a song or a short sound. */
  readSound(path: string): Promise<SoundFacts>
  /** Writes how loud one sound of a recording is into a file: one byte for each 10 ms. */
  writeLevels(job: { readonly path: string, readonly track: number, readonly file: string }): Promise<void>
  /** Writes one sound as the speech model wants it into a file, and how loud it is into another, unless that is there already. */
  writeSound(job: { readonly path: string, readonly track: number, readonly heard: string, readonly levels: string | null }): Promise<void>
  /** Writes down what is said, from the two files of `writeSound`, after the part `after`. Every part comes as soon as it is there. */
  listen(job: ListenJob, onPart: (part: HeardPart) => void, signal: AbortSignal): Promise<void>
  /** Finds where a camera's file stands beside a recording, by a sound that is in both. */
  lineUp(job: LineUpJob, signal: AbortSignal): Promise<LineUp>
  /** Copies the parts from one up to another into a folder. Each is told as soon as it can be read. */
  copy(job: CopyJob, onPart: (part: number) => void, signal: AbortSignal): Promise<void>
  /** Writes a small picture of one moment into a file. */
  writeStill(job: { readonly path: string, readonly atMs: number, readonly isHdr: boolean, readonly file: string }): Promise<void>
  /** Writes a stretch from what the page encoded. */
  takeEncoded(job: StretchJob, signal: AbortSignal): StretchTaker
  /** Writes a stretch from whole pictures, which come straight from the page through the port. */
  takePictures(job: StretchJob & Pick<ExportOrder, "bitsPerSecond">, signal: AbortSignal): PictureTaker
  /** Makes the finished file with its sound and its subtitles. Tells which share of that is done. Rejects with `FullDisk` as every other way of writing. */
  finish(job: FinishJob, onShare: (share: number) => void, signal: AbortSignal): Promise<void>
}

/** Nothing more fits on the disk that was written to. */
export class FullDisk extends Error {}

/** The founder has to choose another file. */
export class UnusableRecording extends Error {
  readonly problem: Extract<Problem["code"], "NoPicture" | "CantBeRead">

  constructor(problem: UnusableRecording["problem"]) {
    super(problem)
    this.problem = problem
  }
}
