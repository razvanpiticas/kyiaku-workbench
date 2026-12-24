import type { Answer, LinkValue, LocalRecording, Problem } from "@workbench/contracts"

import { UnusableRecording, type RecordingFacts, type VideoEngine } from "./video-engine.ts"

/** What a file is for. A later kind, such as a picture or music, gets endings of its own. */
export type LocalFileKind = "Recording"

/** The endings of the files that can be edited, without their dot. */
export const RECORDING_ENDINGS = ["mp4", "mov", "mkv", "webm"] as const
const ENDINGS: Readonly<Record<LocalFileKind, readonly string[]>> = { Recording: RECORDING_ENDINGS }

/** A file that the founder added. Its path stays in here and in the engine. */
export interface LocalFile {
  readonly id: string
  readonly kind: LocalFileKind
  readonly name: string
  readonly path: string
  /** When the file last changed, by the computer's own clock. */
  readonly changedAtMs: number
  readonly facts: RecordingFacts
}

/** The files as they were kept last. */
export interface FileList {
  read(): Promise<readonly LocalFile[]>
  write(files: readonly LocalFile[]): Promise<void>
}

/** What can be asked about a file without opening it for more than a moment. */
export interface Disk {
  nameOf(path: string): string
  /** Nothing when no file is there. */
  look(path: string): Promise<{ readonly sizeBytes: number, readonly changedAtMs: number } | undefined>
  fingerprint(path: string): Promise<string>
}

interface LocalFilesDependencies {
  readonly list: FileList
  readonly disk: Disk
  readonly engine: Pick<VideoEngine, "read">
  readonly newId: () => string
  /** A file was added or found again. */
  readonly changed: () => void
}

/**
 * The files that the founder gave to the video editor. A file is known by its fingerprint, so one that was moved or renamed
 * is found again, and another one under the same name isn't taken for it. Nothing outside learns more than a file's id.
 */
export class LocalFiles {
  readonly #deps: LocalFilesDependencies
  #turn: Promise<unknown> = Promise.resolve()

  constructor(deps: LocalFilesDependencies) {
    this.#deps = deps
  }

  async add(path: string, kind: LocalFileKind): Promise<Answer<LocalRecording>> {
    const read = await this.#read(path, kind)
    return read.ok ? { ok: true, value: await this.#keep(read.value) } : read
  }

  /** Learns where a file is now. Only the same one is taken. */
  async pointTo(fingerprint: string, path: string, kind: LocalFileKind): Promise<Answer<LocalRecording>> {
    const read = await this.#read(path, kind)
    if (!read.ok) return read
    const { name, facts } = read.value
    if (facts.fingerprint !== fingerprint) return refuse({ code: "AnotherRecording", fileName: name, lengthMs: facts.lengthMs })
    return { ok: true, value: await this.#keep(read.value) }
  }

  /** The files with these fingerprints that were ever added on this computer. */
  async here(fingerprints: readonly string[]): Promise<LinkValue<"recordings.here">> {
    const files = await this.#deps.list.read()
    const asked = files.filter(({ facts }) => fingerprints.includes(facts.fingerprint))
    return Object.fromEntries(await Promise.all(asked.map(async file => [file.facts.fingerprint, { id: file.id, isMissing: !await this.#isThere(file) }] as const)))
  }

  /** The file behind an id as it was last seen. It may be gone from there. */
  async find(id: string): Promise<LocalFile | undefined> {
    return (await this.#deps.list.read()).find(candidate => candidate.id === id)
  }

  /** The file behind an id, or nothing when it isn't where it was. */
  async open(id: string): Promise<LocalFile | undefined> {
    const file = await this.find(id)
    return file && await this.#isThere(file) ? file : undefined
  }

  async #read(path: string, kind: LocalFileKind): Promise<Answer<Omit<LocalFile, "id">>> {
    const { disk, engine } = this.#deps
    const name = disk.nameOf(path)
    if (!ENDINGS[kind].some(ending => name.toLowerCase().endsWith(`.${ending}`))) return refuse({ code: "NotAVideo", fileName: name })
    const found = await disk.look(path)
    if (!found) return refuse({ code: "CantBeRead", fileName: name })
    try {
      return { ok: true, value: { kind, name, path, changedAtMs: found.changedAtMs, facts: await engine.read(path) } }
    } catch (error) {
      if (error instanceof UnusableRecording) return refuse({ code: error.problem, fileName: name })
      throw error
    }
  }

  /** The same file keeps its id, wherever it was added from this time. */
  async #keep(added: Omit<LocalFile, "id">): Promise<LocalRecording> {
    const file = await this.#change(files => {
      const known = files.find(({ kind, facts }) => kind === added.kind && facts.fingerprint === added.facts.fingerprint)
      const kept: LocalFile = { ...added, id: known?.id ?? this.#deps.newId() }
      return [[...files.filter(other => other !== known), kept], kept]
    })
    this.#deps.changed()
    return { id: file.id, fileName: file.name, ...file.facts }
  }

  /** Looks closer only when the file isn't as it was: a program may have touched it without changing it. */
  async #isThere(file: LocalFile): Promise<boolean> {
    const { disk } = this.#deps
    const found = await disk.look(file.path)
    if (!found) return false
    if (found.sizeBytes === file.facts.sizeBytes && found.changedAtMs === file.changedAtMs) return true
    if (await disk.fingerprint(file.path) !== file.facts.fingerprint) return false
    await this.#change(files => [files.map(other => other.id === file.id ? { ...other, changedAtMs: found.changedAtMs } : other), undefined])
    return true
  }

  /** One change after the other, so none is lost. */
  #change<T>(work: (files: readonly LocalFile[]) => readonly [readonly LocalFile[], T]): Promise<T> {
    const { list } = this.#deps
    const done = this.#turn.then(async () => {
      const [files, answer] = work(await list.read())
      await list.write(files)
      return answer
    })
    this.#turn = done.catch(() => undefined)
    return done
  }
}

function refuse(problem: Problem): Answer<never> {
  return { ok: false, problem }
}
