import type { CleaningStrength, Encoding, ExportOrder, HeardPart, LineUp, LinkInput, LocalFile, LocalRecording, MadeAs, Problem } from "@workbench/contracts"

/** What a video file is, whatever it is called and wherever it lies. */
export type RecordingFacts = Omit<LocalRecording, "id" | "fileName"> & { readonly videoCodec?: string | undefined, readonly isSeeThrough?: boolean | undefined }
/** What a picture is, and what a song or a short sound is. */
export type PictureFacts = Omit<Extract<LocalFile, { kind: "Picture" }>, "kind" | "id" | "fileName"> & {
  readonly isSeeThrough?: boolean | undefined
  /** Older entries predate dimensions. An imported picture is always read again before it goes to Studio. */
  readonly width?: number | undefined
  readonly height?: number | undefined
}
export type SoundFacts = Omit<Extract<LocalFile, { kind: "Sound" }>, "kind" | "id" | "fileName">

/** One sound of a file, and how the file is opened: as a video, or as a song. */
export interface SoundPlace {
  readonly path: string
  readonly kind: "Recording" | "Sound"
  readonly track: number
}

export interface ListenJob {
  readonly heard: string
  readonly levels: string
  readonly lengthMs: number
  /** A language's code, or "auto". */
  readonly language: string
  /** Minus one for every part. */
  readonly after: number
}

export interface CleanJob {
  readonly path: string
  readonly track: number
  readonly strength: CleaningStrength
  /** How loud the sound is, as "writeLevels" wrote it. */
  readonly levels: string
  readonly file: string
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

/** A part of a video that was written: how large it is, and SHA-256 of its bytes. */
export interface WrittenPart {
  readonly light?: { readonly maxCll: number, readonly maxFall: number } | undefined
  readonly bytes: number
  readonly sha256: string
}

/** One stretch of an export, as its pictures come from the page. */
export interface StretchJob {
  readonly file: string
  /** How many pictures it has. One with more or fewer is refused. */
  readonly frames: number
  readonly pictures: Pick<ExportOrder, "width" | "height" | "frameRate" | "kind" | "pictures" | "isHdr" | "isFullColour">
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
  readonly written: Promise<WrittenPart>
}

/** Takes a stretch as whole pictures, which come straight from the page. */
export interface PictureTaker {
  readonly port: PagePort
  readonly written: Promise<WrittenPart>
}

/** What is heard in one part of a film, by the part's own time: what comes before it has times below 0. */
export interface SoundPartJob extends Pick<ExportOrder, "groups" | "effects"> {
  readonly isPcm?: boolean
  /** The part stays lossless on disk. Measure it with the codec used at the join. */
  readonly forJoin?: "Aac" | "Opus"
  readonly partFromMs?: number
  readonly leadMs?: number
  readonly edges?: { readonly fromMs: number, readonly toMs: number }
  readonly sounds: (SoundPlace & Pick<ExportOrder["sound"][number], "effects" | "group" | "isOnlyWhereVoiceIs"> & {
    readonly fromMs: number
    readonly toMs: number
    /** What the file plays at `fromMs`, and how many parts in a million its clock runs faster than the film's. */
    readonly fileFromMs: number
    readonly clockPpm: number
    readonly effectFromMs?: number
    /** How loud it is over the time. Every line counts, all multiplied. */
    readonly lines: NonNullable<ExportOrder["sound"][number]["lines"]>
  })[]
  readonly lengthMs: number
  /** First all of it is made louder, then its peaks are held, and at last it is turned down. Null for a page from before, whose sounds are only put together. */
  readonly loudness: { readonly liftDb: number, readonly turnedDownDb: number } | null
  readonly file: string
}

/** How loud a part of a sound is, beside the file: its energy for each 100 ms, as an ear weighs it, and its highest point in dB. That is null when nothing is heard, and when the sounds are only put together. */
export interface SoundPartFacts extends WrittenPart {
  readonly energy: readonly number[]
  readonly peakDb: number | null
}

/** Pictures as they lie in a recording, from one of them on, with the two files that `writePictures` wrote of it. */
export interface CopiedPictures {
  readonly path: string
  readonly index: string
  readonly sets: string
  readonly fromPicture: number
}

/** A picture of a film with those that follow it from the same place, and what it is compared with. */
export interface CheckedPlace {
  readonly picture: number
  readonly count: number
  /** A stretch that begins with it, or a recording. */
  readonly from: { readonly kind: "Stretch", readonly file: string } | { readonly kind: "Recording" } & Omit<CopiedPictures, "sets">
  /** The part of the sound that is heard with it, and when that begins in the film. */
  readonly sound?: { readonly file: string, readonly startsMs: number }
}

/** A finished file, and where it is compared with what it was made of. */
export interface CheckJob extends Pick<FilmJob, "video" | "frames" | "frameRate" | "encoding"> {
  readonly places: CheckedPlace[]
}

/** Which of the places are wrong. None is named when something is wrong that holds for all of the file. */
export type FilmCheck = { readonly isRight: true } | { readonly isRight: false, readonly places: readonly number[] }

/** What makes the finished file out of its parts. */
export interface FilmJob extends Pick<ExportOrder, "frames" | "frameRate" | "lines"> {
  readonly encoding?: Encoding
  /** How many pictures each stretch holds once it is drawn, and how many of them the film shows. A copied one is drawn only when its recording doesn't give it, and then told as damaged. */
  readonly pictures: { readonly frames: number, readonly uses: number, readonly copied?: CopiedPictures }[]
  /** How many parts the sound has. */
  readonly sounds: number
  readonly video: string
  /** Null when nobody speaks. */
  readonly subtitles: { readonly srt: string, readonly vtt: string } | null
}

/** A stretch of a film's pictures or a part of its sound, by its place in the order. */
export interface FilmPart {
  readonly what: "Picture" | "Sound"
  readonly index: number
}

/** What is told while a film is written: how many bytes of its parts are in it, or that a part has other bytes than it had, or is gone. Why that is it says in words for the log, which name no file, and how often it had heard by then that the sound comes anew. */
export type FilmNews = { readonly kind: "Wrote", readonly bytes: number } | FilmPart & { readonly kind: "Damaged", readonly why: string, readonly soundTry: number }

/** A film that is being written. */
export interface FilmWriting {
  /** Says where a part lies, as soon as it is there. A damaged one is waited for anew. */
  there(part: FilmPart & Pick<WrittenPart, "sha256" | "light"> & { readonly file: string }): void
  /** Says that all parts of the sound come anew, also those that were there. Only while one of them is still missing. */
  soundAnew(): void
  /** Resolves when the file is whole. Rejects with `FullDisk` as every other way of writing. */
  readonly written: Promise<void>
}

/** A local still picture, or a moment in a video. */
export interface ComparedPicture {
  readonly path: string
  readonly atMs?: number
}

export interface CompareJob {
  readonly one: ComparedPicture
  readonly other: ComparedPicture
  readonly file: string
}

type HeardOrder = NonNullable<LinkInput<"sight.done">["hear"]>
type AtSound = SoundPlace & Pick<ExportOrder["sound"][number], "startMs" | "atMs" | "endMs" | "lines" | "clockPpm" | "effects" | "group" | "isOnlyWhereVoiceIs">
export type HearJob = { readonly fromMs?: number | undefined, readonly toMs?: number | undefined } & (
  | { readonly file: string }
  | Omit<HeardOrder, "sound"> & { readonly sounds: AtSound[] }
)

/** Reads and makes video files, apart from everything else that Workbench does. It opens a file of the founder for reading only. */
export interface VideoEngine {
  fits?(job: LinkInput<"exports.limits">): Promise<boolean>
  bands(job: SoundPlace & { file: string, lengthMs: number }, onShare: (share: number) => void, signal: AbortSignal): Promise<void>
  beats(job: { bands: string, file: string }, signal: AbortSignal): Promise<void>
  makeSound(job: SoundPlace & { file: string, as: MadeAs }, onShare: (share: number) => void, signal: AbortSignal): Promise<void>
  compare(jobs: CompareJob[], signal: AbortSignal): Promise<object[]>
  hear(job: HearJob, signal: AbortSignal): Promise<object>
  /** Rejects with `UnusableRecording` when the file is the reason. */
  read(path: string): Promise<RecordingFacts>
  /** The same for a picture. How large it is seen is for the page to say. */
  readPicture(path: string): Promise<PictureFacts>
  /** The same for a song or a short sound. */
  readSound(path: string): Promise<SoundFacts>
  /** Writes how loud one sound of a file is into another: one byte for each 10 ms. */
  writeLevels(job: SoundPlace & { readonly file: string }): Promise<void>
  /** The same as an ear weighs it: one `float32` for each 100 ms, the energy of both sides added. */
  writeLoudness(job: SoundPlace & { readonly file: string }): Promise<void>
  /** How loud all of one sound is, in LUFS. Null for one in which nothing is heard. */
  lufs(sound: SoundPlace, signal: AbortSignal): Promise<number | null>
  /** Writes one sound of a recording with a clean voice, behind every other program. Tells which share of that is done. */
  cleanVoice(job: CleanJob, onShare: (share: number) => void, signal: AbortSignal): Promise<void>
  /** Writes a song that no page can decode as one that every page can. False when pages read the song itself, and nothing is written. */
  writeReadable(job: { readonly path: string, readonly file: string }): Promise<boolean>
  /** Writes one sound as the speech model wants it into a file, and how loud it is into another, unless that is there already. */
  writeSound(job: SoundPlace & { readonly heard: string, readonly levels: string | null }): Promise<void>
  /** Writes down what is said, from the two files of `writeSound`, after the part `after`. Every part comes as soon as it is there. */
  listen(job: ListenJob, onPart: (part: HeardPart) => void, signal: AbortSignal): Promise<void>
  /** Finds where a camera's file stands beside a recording, by a sound that is in both. */
  lineUp(job: LineUpJob, signal: AbortSignal): Promise<LineUp>
  /** Copies the parts from one up to another into a folder. Each is told as soon as it can be read. */
  copy(job: CopyJob, onPart: (part: number) => void, signal: AbortSignal): Promise<void>
  /** Writes a small picture of one moment into a file. */
  writeStill(job: { readonly path: string, readonly atMs: number, readonly isHdr: boolean, readonly file: string }): Promise<void>
  /** Writes down when each picture of a recording is shown, how large it is and where a run of them can be copied, and what describes them. False when no film can take any, and nothing is written. */
  writePictures(job: { readonly path: string, readonly file: string, readonly sets: string }): Promise<boolean>
  /** Writes a stretch from what the page encoded. */
  takeEncoded(job: StretchJob, signal: AbortSignal): StretchTaker
  /** Writes a stretch from whole pictures, which come straight from the page through the port. It can let the other programs go first. */
  takePictures(job: StretchJob & Pick<ExportOrder, "bitsPerSecond"> & Pick<CopyJob, "givesWay">, signal: AbortSignal): PictureTaker
  /** Writes what is heard in one part of a film. Several can be asked for at once. */
  soundPart(job: SoundPartJob, signal: AbortSignal): Promise<SoundPartFacts>
  /** How far back a sound part listens before it begins. */
  effectMemoryMs?(effects: NonNullable<ExportOrder["effects"]>): number
  /** Makes the finished file with its subtitles, in the order of its parts, while the last ones are still made. */
  film(job: FilmJob, onNews: (news: FilmNews) => void, signal: AbortSignal): FilmWriting
  /** Compares a finished file with what it was made of. */
  check(job: CheckJob, signal: AbortSignal): Promise<FilmCheck>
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
