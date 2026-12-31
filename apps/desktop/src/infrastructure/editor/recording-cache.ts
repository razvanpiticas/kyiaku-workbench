import { access, copyFile, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { CleaningStrength } from "@workbench/contracts"
import { folderSize } from "@workbench/packaging/folder-size"
import { pictureIndexIn } from "@workbench/video-engine"

import type { RecordingIndexes, RecordingPictures } from "../../application/editor/copied-recordings.ts"
import type { SoundPlace, VideoEngine } from "../../application/editor/video-engine.ts"
import type { HeardFile, RecordingFile, SoundFile } from "../../application/editor/file-kinds.ts"
import type { SoundStorage } from "../../application/editor/made-sounds.ts"
import type { Sounds } from "../../application/editor/transcriptions.ts"
import type { CleanedVoices } from "../../application/editor/voice-cleaning.ts"
import { removeFolder } from "../folders.ts"

/** Its name in the folder of the video editor. */
const CACHE_FOLDER = "cache"
const STILLS_FOLDER = "stills"
const READABLE_FILE = "readable.mkv"
const LIMIT_BYTES = 20_000_000_000
/** Of the time that a clean voice takes, the cleaning itself. The rest is measuring what came out. */
const CLEANING_SHARE = 0.85
/** Stands in the names of a cleaned voice, of what is measured of it and of the parts of a video in which it is heard. It goes up when the engine cleans in another way, so that whatever was kept from before is made again. */
const CLEANING_RULE = 3

/** Stands in the name of what is written down of a recording's pictures. It goes up when the engine writes down something else, or finds that others can be copied. */
const PICTURES_RULE = 1

/** What is measured of a sound: its loudest point every 10 ms, for its wave, or how loud an ear hears it every 100 ms. */
const MEASURES = {
  levels: (engine, job) => engine.writeLevels(job),
  loudness: (engine, job) => engine.writeLoudness(job),
} as const satisfies Readonly<Record<string, (engine: VideoEngine, job: SoundPlace & { readonly file: string }) => Promise<void>>>
export type Measure = keyof typeof MEASURES
const MEASURE_NAMES = ["levels", "loudness"] as const satisfies readonly Measure[]

/** A file of the founder, by what it holds. */
interface Known {
  readonly facts: { readonly fingerprint: string }
}

/**
 * What was worked out from the founder's files, in a folder for each fingerprint. All of it can be made again, so the longest
 * unused goes first when it takes more than 20 GB.
 */
export class RecordingCache implements Sounds, CleanedVoices, RecordingIndexes, SoundStorage {
  readonly #folder: string
  readonly #changed: string
  readonly #engine: VideoEngine
  /** What is being made, so that asking twice makes it once. */
  readonly #making = new Map<string, Promise<void>>()
  readonly #used = new Set<string>()
  /** The songs that pages decode themselves, by their fingerprints. */
  readonly #readAsTheyAre = new Set<string>()

  constructor(folder: string, engine: VideoEngine) {
    this.#folder = join(folder, CACHE_FOLDER)
    this.#changed = join(folder, "made-sounds")
    this.#engine = engine
  }

  folderOf(fingerprint: string): string {
    return join(this.#folder, fingerprint)
  }

  /** The file with what was measured of one sound. */
  measured(what: Measure, { path, kind, facts }: HeardFile, track: number): Promise<string> {
    return this.#file({ facts }, [`${what}-${track}`], file => MEASURES[what](this.#engine, { path, kind, track, file }))
  }

  /** Keeps the loudness of a sound that was measured elsewhere, unless it is there already. */
  async keepLevels(recording: RecordingFile, track: number, measured: string): Promise<void> {
    await this.#file(recording, [`levels-${track}`], file => copyFile(measured, file))
  }

  /** The same file when it was made before, which needs nothing of the founder's. */
  async keptMeasure(what: Measure, sound: HeardFile, track: number): Promise<string | undefined> {
    const file = this.#place(sound, `${what}-${track}`)
    return await isThere(file) ? file : undefined
  }

  voiceName(track: number, strength: CleaningStrength): string {
    return cleanedName(track, strength)
  }

  /** The file with a cleaned voice, or nothing when it isn't there. */
  async voice(recording: Known, track: number, strength: CleaningStrength): Promise<string | undefined> {
    const file = this.#place(recording, voiceFile(track, strength))
    return await isThere(file) ? file : undefined
  }

  async makeVoice(recording: RecordingFile, track: number, strength: CleaningStrength, onShare: (share: number) => void, signal: AbortSignal): Promise<void> {
    const levels = await this.measured("levels", recording, track)
    const file = this.#place(recording, voiceFile(track, strength))
    await this.#prepare(recording, file)
    await this.#engine.cleanVoice({ path: recording.path, track, strength, levels, file }, share => onShare(share * CLEANING_SHARE), signal)
    // Whoever hears it asks for these at once.
    await Promise.all(MEASURE_NAMES.map(what => this.measuredVoice(what, recording, track, strength)))
  }

  /** The file with what was measured of a cleaned voice, or nothing while that isn't there. */
  async measuredVoice(what: Measure, recording: Known, track: number, strength: CleaningStrength): Promise<string | undefined> {
    const path = await this.voice(recording, track, strength)
    // It is alone in its file.
    return path === undefined ? undefined : this.#file(recording, [`${what}-${cleanedName(track, strength)}`], file => MEASURES[what](this.#engine, { path, kind: "Recording", track: 0, file }))
  }

  /** Where a page reads a song: the founder's own file, or one that was made of it when no page can decode that. */
  async readable(song: SoundFile): Promise<string> {
    const { path, facts: { fingerprint } } = song
    if (this.#readAsTheyAre.has(fingerprint)) return path
    const made = await this.#file(song, [READABLE_FILE], async file => {
      if (!await this.#engine.writeReadable({ path, file })) this.#readAsTheyAre.add(fingerprint)
    })
    return this.#readAsTheyAre.has(fingerprint) ? path : made
  }

  /** The files that writing down one sound needs: how loud it is, and the sound itself, which is large. */
  async sound(recording: HeardFile, track: number): Promise<{ readonly levels: string, readonly heard: string }> {
    const levels = this.#place(recording, `levels-${track}`)
    const heard = this.#place(recording, `sound-${track}`)
    const beside = this.#making.get(levels)
    // Whoever wants the loudness meanwhile waits for this reading in place of beginning one more.
    await this.#once(beside ? [heard] : [heard, levels], async () => {
      await beside
      const hasLevels = await isThere(levels)
      if (hasLevels && await isThere(heard)) return
      await this.#prepare(recording, heard)
      await this.#engine.writeSound({ path: recording.path, kind: recording.kind, track, heard, levels: hasLevels ? null : levels })
    })
    return { levels, heard }
  }

  /** Lets go of the sound itself, once all of it is written down. */
  async dropSound(recording: HeardFile, track: number): Promise<void> {
    await rm(this.#place(recording, `sound-${track}`), { force: true })
  }

  async pictures(recording: RecordingFile): Promise<RecordingPictures | undefined> {
    const name = `pictures-${PICTURES_RULE}`
    const sets = this.#place(recording, `${name}-sets`)
    // An empty one says that nothing of the recording can be copied, so that nobody looks through it again.
    const index = await this.#file(recording, [name], async file => {
      if (!await this.#engine.writePictures({ path: recording.path, file, sets })) await writeFile(file, "")
    })
    const written = await readFile(index)
    return written.length === 0 ? undefined : { index, sets, encoder: await readFile(sets, "latin1"), bytes: pictureIndexIn(written).bytes }
  }

  /** The file with a small picture of one moment. */
  still(recording: RecordingFile, atMs: number): Promise<string> {
    return this.#file(recording, [STILLS_FOLDER, `${atMs}.jpg`], file => this.#engine.writeStill({ path: recording.path, atMs, isHdr: recording.facts.isHdr, file }))
  }

  /** A folder of the recording for files that come one by one. It is there from now on. */
  async folder(recording: RecordingFile, name: string): Promise<string> {
    const folder = this.#place(recording, name)
    await mkdir(folder, { recursive: true })
    await this.#use(this.#place(recording))
    return folder
  }

  async soundFile(key: string, kind: "made" | "bands" | "beats"): Promise<{ path: string, exists: boolean }> {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("A sound has no key.")
    const folder = join(this.#changed, key)
    await mkdir(folder, { recursive: true })
    await this.#use(folder)
    const path = join(folder, { made: "sound.wav", bands: "bands.f32", beats: "beats.json" }[kind])
    return { path, exists: await isThere(path) }
  }

  async #entries(root: string) {
    const names = await readdir(root).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    return Promise.all(names.map(async name => {
      const folder = join(root, name)
      return { folder, bytes: await folderSize(folder), usedAtMs: (await stat(folder)).mtimeMs }
    }))
  }

  /** Copies and made sounds share 20 GB. What is used in this Workbench stays. */
  async trim(): Promise<void> {
    const folders = [...await this.#entries(this.#folder), ...await this.#entries(this.#changed)]
    let bytes = folders.reduce((sum, folder) => sum + folder.bytes, 0)
    for (const { folder, bytes: freed } of folders.toSorted((one, other) => one.usedAtMs - other.usedAtMs)) {
      if (bytes <= LIMIT_BYTES) return
      if (this.#used.has(folder)) continue
      await removeFolder(folder)
      bytes -= freed
    }
  }

  async #file(recording: Known, name: readonly string[], make: (file: string) => Promise<void>): Promise<string> {
    const file = this.#place(recording, ...name)
    await this.#once([file], async () => {
      await this.#prepare(recording, file)
      if (!await isThere(file)) await make(file)
    })
    return file
  }

  #place({ facts: { fingerprint } }: Known, ...name: readonly string[]): string {
    return join(this.folderOf(fingerprint), ...name)
  }

  /** Makes files that come together, unless the first of them is being made. */
  #once([first, ...others]: readonly [string, ...string[]], make: () => Promise<void>): Promise<void> {
    const running = this.#making.get(first)
    if (running) return running
    const files = [first, ...others]
    const made = make().finally(() => { for (const file of files) this.#making.delete(file) })
    for (const file of files) this.#making.set(file, made)
    return made
  }

  async #prepare(recording: Known, file: string): Promise<void> {
    await mkdir(join(file, ".."), { recursive: true })
    await this.#use(this.#place(recording))
  }

  /** The folder's own time says when it was used last. */
  async #use(folder: string): Promise<void> {
    if (this.#used.has(folder)) return
    this.#used.add(folder)
    const now = new Date()
    await utimes(folder, now, now)
  }
}

function voiceFile(track: number, strength: CleaningStrength): string {
  return `voice-${cleanedName(track, strength)}.mkv`
}

function cleanedName(track: number, strength: CleaningStrength): string {
  return `${track}-${strength}-${CLEANING_RULE}`
}

function isThere(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false)
}
