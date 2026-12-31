import type { PutSceneFilesInput } from "@workbench/contracts"

import type { ReadSceneFile } from "./file-kinds.ts"
import type { LocalFiles } from "./local-files.ts"
import { checkPages, factsOf, FolderRefusal, inBatches, type SceneSources, type SceneText } from "./scene-files.ts"

export type ScenePut = { readonly path: string } & (
  | { readonly file: ReturnType<typeof factsOf>, readonly isVoice?: true }
  | { readonly code: Pick<SceneText, "sha256" | "bytes"> }
)

export interface FolderRun {
  readonly projectId: string
  readonly runId: string
  readonly signal: AbortSignal
}

export interface SavedSceneFile {
  readonly path: string
  readonly fileId: string
}

export interface VoiceProgress {
  readonly transcriptId: string
  readonly fileId: string
  readonly heardLanguage: string | null
  readonly isComplete: boolean
  readonly partCount: number
}

/** The server receives a folder of content names, never the path of a file on a member's computer. */
export interface FolderService {
  missing(run: FolderRun, names: readonly string[]): Promise<readonly string[]>
  send(run: FolderRun, source: SceneText): Promise<void>
  put(run: FolderRun, put: readonly ScenePut[], gone: readonly string[]): Promise<readonly SavedSceneFile[]>
  voices(run: FolderRun, signal: AbortSignal): Promise<readonly VoiceProgress[]>
}

export interface MadeFilePlace {
  sources(input: PutSceneFilesInput, signal: AbortSignal): Promise<SceneSources>
  keep(file: ReadSceneFile, signal: AbortSignal): Promise<{ readonly file: ReadSceneFile, readonly isNew: boolean }>
  remove(path: string): Promise<void>
}

interface SceneFolderDependencies {
  readonly disk: MadeFilePlace
  readonly studio: FolderService
  readonly files: Pick<LocalFiles, "inspect" | "made" | "copied" | "deleted">
  readonly isOpen: (projectId: string) => boolean
  /** A deletion after a refusal couldn't remove a private copy. */
  readonly failed: (error: unknown) => void
}

interface FileReport {
  readonly path: string
  readonly kind: "File"
  readonly fileId: string
  readonly file: string
  readonly lengthMs: number | null
  readonly sizeBytes: number
  readonly isSeeThrough: boolean
  readonly asVoice: boolean
  readonly words?: VoiceProgress | string
}

export interface PutResult {
  readonly files: readonly (FileReport | { readonly kind: "Code", readonly path: string, readonly sha256: string })[]
  readonly refused: readonly { readonly path: string, readonly why: string }[]
  readonly gone: readonly string[]
}

/** Owns the project references to private copies. A folder change, a copy and a deletion cannot race each other. */
export class SceneFolder {
  readonly #deps: SceneFolderDependencies
  #turn: Promise<unknown> = Promise.resolve()

  constructor(deps: SceneFolderDependencies) {
    this.#deps = deps
  }

  async put(input: PutSceneFilesInput, signal: AbortSignal): Promise<PutResult> {
    const run = { projectId: input.projectId, runId: input.runId, signal }
    const result = await this.#inTurn(() => this.#put(input, run))
    // Nothing waits on the folder while the page writes the words down.
    const voices = result.files.flatMap(file => file.kind === "File" && file.asVoice ? [file.fileId] : [])
    if (!voices.length) return result
    const words = await this.#words(run, voices)
    return { ...result, files: result.files.map(file => file.kind === "File" && file.asVoice ? { ...file, words: words.get(file.fileId) ?? noWordsYet(this.#deps.isOpen(run.projectId)) } : file) }
  }

  copied(projectId: string, copyId: string): Promise<void> {
    return this.#inTurn(() => this.#deps.files.copied(projectId, copyId))
  }

  /** A cut-out requested by the founder. The page registers it in the film, and this copy follows the project. */
  own(projectId: string, path: string, signal: AbortSignal): Promise<string> {
    return this.#inTurn(async () => {
      const { disk, files, failed } = this.#deps
      const read = await files.inspect(path)
      if (!read.ok) throw new FolderRefusal("The finished file couldn't be read.")
      const { file, isNew } = await disk.keep(read.value, signal)
      try {
        signal.throwIfAborted()
        await files.made(projectId, [file])
        return file.facts.fingerprint
      } catch (error) {
        if (isNew) await disk.remove(file.path).catch(failed)
        throw error
      }
    })
  }

  deleted(projectId: string): Promise<void> {
    return this.#inTurn(async () => {
      const paths = await this.#deps.files.deleted(projectId)
      for (const path of paths) await this.#deps.disk.remove(path)
    })
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work)
    // The caller gets the failure. A later project doesn't inherit it.
    this.#turn = next.then(() => undefined, () => undefined)
    return next
  }

  async #words(run: FolderRun, ids: readonly string[]): Promise<ReadonlyMap<string, VoiceProgress>> {
    const { studio, isOpen, failed } = this.#deps
    const words = new Map<string, VoiceProgress>()
    const limit = AbortSignal.any([run.signal, AbortSignal.timeout(WAIT_FOR_WORDS_MS)])
    try {
      while (!limit.aborted && isOpen(run.projectId)) {
        for (const progress of await studio.voices(run, limit)) words.set(progress.fileId, progress)
        if (ids.every(id => words.get(id)?.isComplete) || limit.aborted) break
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(later)
            limit.removeEventListener("abort", done)
            resolve()
          }
          const later = setTimeout(done, ASK_AGAIN_MS)
          limit.addEventListener("abort", done, { once: true })
        })
      }
    } catch (error) {
      if (!limit.aborted) failed(error)
    }
    run.signal.throwIfAborted()
    return words
  }

  async #put(input: PutSceneFilesInput, run: FolderRun): Promise<PutResult> {
    const { projectId, gone = [] } = input
    const { disk, studio, files, failed } = this.#deps
    const { signal } = run
    signal.throwIfAborted()
    const sources = await disk.sources(input, signal)
    checkPages(sources)
    for (const path of gone) if (sources.has(path)) throw new FolderRefusal("“" + path + "” can't be added and taken out at the same time.")
    if (new Set(gone).size !== gone.length) throw new FolderRefusal("Name each path to take out once.")
    if (!sources.size && !gone.length) throw new FolderRefusal("The folder is empty. Add a file to it first.")
    const texts = new Map<string, SceneText>()
    const copies = new Map<string, ReadSceneFile>()
    const refused: { path: string, why: string }[] = []
    const added = new Set<string>()
    let submitted = false
    try {
      // Read first. A large page is refused before even a question about a missing file is sent.
      for (const [path, source] of sources) {
        signal.throwIfAborted()
        if ("text" in source) {
          texts.set(source.sha256, source)
          continue
        }
        const read = await files.inspect(source.local)
        if (!read.ok || (source.asVoice && read.value.kind !== "Sound") ||
            (read.value.kind === "Picture" && (!read.value.facts.width || !read.value.facts.height))) {
          refused.push({ path, why: unusable(path, source.asVoice) })
          continue
        }
        const codec = read.value.kind === "Recording" && read.value.facts.videoCodec
        if (codec && !PLAYABLE.has(codec)) {
          refused.push({ path, why: unusable(path, false, codec === "prores" ? "ProRes" : codec) })
          continue
        }
        const { file, isNew } = await disk.keep(read.value, signal)
        if (isNew) added.add(file.path)
        copies.set(path, file)
      }
      const put: ScenePut[] = []
      for (const [path, source] of sources) {
        if ("text" in source) {
          put.push({ path, code: { sha256: source.sha256, bytes: source.bytes } })
        } else {
          const file = copies.get(path)
          if (file) put.push({ path, file: factsOf(file), ...source.asVoice && { isVoice: true } })
        }
      }
      if (!put.length && !gone.length) return { files: [], refused, gone }
      const missing = await studio.missing(run, [...texts.keys()])
      await inBatches([...new Set(missing)], async sha256 => {
        signal.throwIfAborted()
        const text = texts.get(sha256)
        if (!text) throw new Error("Benevox asked for code outside the folder")
        await studio.send(run, text)
      })
      signal.throwIfAborted()
      // Keep local files before the step arrives on any open page. An uncertain reply may mean the step was saved.
      await files.made(projectId, [...copies.values()])
      submitted = true
      const saved = await studio.put(run, put, gone)
      const ids = new Map(saved.map(file => [file.path, file.fileId]))
      const report: PutResult["files"][number][] = []
      for (const item of put) {
        const { path } = item
        if ("code" in item) report.push({ kind: "Code", path, sha256: item.code.sha256 })
        else {
          const fileId = ids.get(path)
          const source = sources.get(path)
          if (!fileId || !source || !("local" in source)) throw new Error("Benevox didn't name a file that was added")
          const { fingerprint, lengthMs, sizeBytes } = item.file
          const facts = copies.get(path)?.facts
          const isSeeThrough = facts && "isSeeThrough" in facts ? facts.isSeeThrough === true : /\.(svg|gif|apng|avif)$/i.test(path)
          report.push({ kind: "File", path, fileId, file: fingerprint, lengthMs, sizeBytes, isSeeThrough, asVoice: source.asVoice })
        }
      }
      return { files: report, refused, gone }
    } finally {
      if (!submitted) for (const path of added) await disk.remove(path).catch(failed)
    }
  }
}

const PLAYABLE = new Set(["vp8", "vp9", "av1", "h264", "hevc"])
const WAIT_FOR_WORDS_MS = 90_000
const ASK_AGAIN_MS = 2_000

function noWordsYet(isOpen: boolean): string {
  return isOpen ? "Its words aren't ready yet. Check with read_edit_words." : "Its words are written down once the project is open."
}

function unusable(path: string, voice: boolean, codec?: string): string {
  const name = "“" + path + "”"
  if (voice || /\.(mp3|wav|m4a|ogg|flac)$/i.test(path)) return name + " can't be heard here. Turn it into WAV."
  if (/\.(mp4|mov|webm|mkv)$/i.test(path)) return name + (codec ? " is " + codec + ", which" : "") + " can't be shown here. Turn it into WebM with VP9, which keeps it see-through: ffmpeg -c:v libvpx-vp9 -pix_fmt yuva420p."
  return name + " can't be drawn here. Turn it into PNG."
}
