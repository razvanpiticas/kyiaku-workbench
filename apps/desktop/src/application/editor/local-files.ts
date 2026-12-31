import type { Answer, FileUse, LinkValue, Problem } from "@workbench/contracts"

import { FILE_KINDS, KINDS_FOR, kindOf, type Answered, type FileReader, type LocalFile, type LocalFileKind, type ReadFile, type ReadSceneFile, type RecordingFile } from "./file-kinds.ts"
import { UnusableRecording } from "./video-engine.ts"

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

/** Where pictures lie that came without a place on the disk. */
export interface PastedFiles {
  /** Writes a picture and answers where. It is called by its name, as far as a file can have that. */
  keep(name: string, bytes: Uint8Array): Promise<{
    readonly path: string
    /** Takes it off the disk again, unless it was there before. */
    readonly takeBack: () => Promise<void>
  }>
}

/** A file of a look as Benevox names it. */
export interface LookFileName {
  readonly name: string
  readonly fingerprint: string
  readonly bytes: number
}

/** Where the files of an organisation's looks lie, which come from Benevox and not from the founder's own folders. */
export interface LookFilePlace {
  /** How many bytes this computer lacks for a file; 0 when there is room. */
  missingFor(bytes: number): Promise<number>
  /** Writes a file and answers where. Nothing, and nothing is left of it, when other bytes came than were announced. */
  keep(file: LookFileName, body: AsyncIterable<Uint8Array>): Promise<{ readonly path: string, readonly takeBack: () => Promise<void> } | undefined>
  holds(path: string): boolean
  /** Remembers that a file there was asked for now. Nothing happens for one that lies elsewhere. */
  used(path: string): Promise<void>
  /** Empties what nobody used for long, when all of it takes too much. */
  trim(): Promise<void>
}

/** A file as a page hears of it, and what it was used for last. */
export interface UsedFile {
  readonly file: Answered<LocalFileKind>
  readonly use: FileUse
}

interface LocalFilesDependencies {
  readonly list: FileList
  readonly disk: Disk
  readonly pasted: PastedFiles
  readonly looks: LookFilePlace
  readonly engine: FileReader
  readonly newId: () => string
  readonly now: () => number
  /** A file was added or found again. */
  readonly changed: () => void
  /** Making room among the files of looks failed. The file that came is there all the same. */
  readonly untrimmed: (error: unknown) => void
}

/**
 * The files that the founder gave to the video editor. A file is known by its fingerprint, so one that was moved or renamed
 * is found again, and another one under the same name isn't taken for it. Of a picture that was changed in another program,
 * a page hears what lies in its place now. Nothing outside learns more than a file's id.
 */
export class LocalFiles {
  readonly #deps: LocalFilesDependencies
  #turn: Promise<unknown> = Promise.resolve()

  constructor(deps: LocalFilesDependencies) {
    this.#deps = deps
  }

  /** @param kinds What it may be. Its name says which of them it is. */
  async add<Kind extends LocalFileKind>(path: string, kinds: readonly Kind[]): Promise<Answer<Answered<Kind>>> {
    const read = await this.#read(path, kinds)
    return read.ok ? { ok: true, value: await this.#take(read.value) } : read
  }

  /** Learns where a file is now. Only the same one is taken. */
  async pointTo<Kind extends LocalFileKind>(fingerprint: string, path: string, kinds: readonly Kind[]): Promise<Answer<Answered<Kind>>> {
    const read = await this.#read(path, kinds)
    if (!read.ok) return read
    const { name, facts } = read.value
    if (facts.fingerprint !== fingerprint) return refuse({ code: "AnotherRecording", fileName: name, ..."lengthMs" in facts && { lengthMs: facts.lengthMs } })
    return { ok: true, value: await this.#take(read.value) }
  }

  /** Adds a picture that is nowhere on the disk yet: one that was copied out of another program. From then on it is a file like the others. */
  async paste(name: string, bytes: Uint8Array): Promise<Answer<Answered<"Picture">>> {
    if (kindOf(name, ["Picture"]) === undefined) return refuse({ code: "NotUsable", fileName: name })
    const { path, takeBack } = await this.#deps.pasted.keep(name, bytes)
    let isAdded = false
    try {
      const added = await this.add(path, ["Picture"])
      isAdded = added.ok
      return added
    } finally {
      // Nothing would ever name it.
      if (!isAdded) await takeBack()
    }
  }

  /**
   * Takes a file of a look, which a colleague added on another computer. From then on it is a file like the others, without
   * internet too. One that is here already is answered at once, wherever it lies.
   */
  async takeFromLook(file: LookFileName, body: AsyncIterable<Uint8Array>): Promise<Answer<Answered<LocalFileKind>>> {
    const { looks, disk } = this.#deps
    const known = (await this.#deps.list.read()).find(({ facts }) => facts.fingerprint === file.fingerprint)
    if (known && await this.#isThere(known)) return { ok: true, value: answered(known) }
    const missingBytes = await looks.missingFor(file.bytes)
    if (missingBytes > 0) return refuse({ code: "NoRoom", missingBytes })
    const kept = await looks.keep(file, body)
    if (!kept) return refuse({ code: "CantBeRead", fileName: file.name })
    let isTaken = false
    try {
      if (await disk.fingerprint(kept.path) !== file.fingerprint) return refuse({ code: "CantBeRead", fileName: file.name })
      const added = await this.add(kept.path, KINDS_FOR.Anything)
      isTaken = added.ok
      return added
    } finally {
      if (isTaken) await looks.trim().catch(this.#deps.untrimmed)
      else await kept.takeBack()
    }
  }

  /** Remembers that a file was put into a video now. Nothing happens for one that isn't known. */
  async used(id: string, use: FileUse): Promise<void> {
    const atMs = this.#deps.now()
    await this.#change(files => [files.map(file => file.id === id ? { ...file, usedAtMs: { ...file.usedAtMs, [use]: atMs } } : file), undefined])
  }

  /** The files that were put into any video for one of these uses and are still there, the last used first. */
  async usedBefore(uses: readonly FileUse[], atMost: number): Promise<Answered<LocalFileKind>[]> {
    return (await this.usedFor(uses, atMost)).map(({ file }) => file)
  }

  /** The same with what each was used for last. */
  async usedFor(uses: readonly FileUse[], atMost: number): Promise<UsedFile[]> {
    const used = (await this.#deps.list.read()).flatMap(file => {
      const [last] = uses.flatMap(use => file.usedAtMs?.[use] === undefined ? [] : [{ use, atMs: file.usedAtMs[use] }]).toSorted((one, other) => other.atMs - one.atMs)
      return last ? [{ file, ...last }] : []
    })
    const there: UsedFile[] = []
    for (const { file, use } of used.toSorted((one, other) => other.atMs - one.atMs)) {
      if (there.length === atMost) break
      if (await this.#isThere(file)) there.push({ file: answered(file), use })
    }
    return there
  }

  /** The files with these fingerprints that were ever added on this computer, and what became of a picture that was changed in its place. */
  async here(fingerprints: readonly string[]): Promise<LinkValue<"recordings.here">> {
    const files = await this.#deps.list.read()
    const asked = files.filter(({ facts }) => fingerprints.includes(facts.fingerprint))
    const standings = await Promise.all(asked.map(async file => [file.facts.fingerprint, await this.#standingOf(file)] as const))
    // A copy in a project may still be here after its original moved, or the other way round.
    return Object.fromEntries(standings.toSorted(([, a], [, b]) => Number(b.isMissing) - Number(a.isMissing)))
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

  /** The same for whoever works on recordings only. */
  async openRecording(id: string): Promise<RecordingFile | undefined> {
    const file = await this.open(id)
    return file?.kind === "Recording" ? file : undefined
  }

  /** Inspects a private copy. Registration waits for the whole folder, so one large scene writes one list. */
  async inspect(path: string): Promise<Answer<ReadSceneFile>> {
    const answer = await this.#read(path, KINDS_FOR.SceneFile)
    // The kind and facts are a pair, chosen together by #read.
    return answer.ok ? { ok: true, value: answer.value as ReadSceneFile } : answer
  }

  async made(projectId: string, added: readonly ReadSceneFile[]): Promise<void> {
    if (added.length === 0) return
    await this.#change(files => {
      const byPrint = new Map(files.filter(file => file.madeFor).map(file => [file.facts.fingerprint, file]))
      for (const file of added) {
        const known = byPrint.get(file.facts.fingerprint)
        const madeFor = [...new Set([...(known?.madeFor ?? []), projectId])]
        byPrint.set(file.facts.fingerprint, { ...file, madeFor, id: known?.id ?? this.#deps.newId(), ...known?.usedAtMs && { usedAtMs: known.usedAtMs } })
      }
      return [[...files.filter(file => !file.madeFor), ...byPrint.values()], undefined]
    })
    this.#deps.changed()
  }

  /** A copy of the project gets the same local files, including those a taken-back step needs. */
  async copied(projectId: string, copyId: string): Promise<void> {
    await this.#change(files => [files.map(file => file.madeFor?.includes(projectId) && !file.madeFor.includes(copyId) ? { ...file, madeFor: [...file.madeFor, copyId] } : file), undefined])
  }

  /** Only paths to private copies with no other project left may be removed. */
  async deleted(projectId: string): Promise<readonly string[]> {
    return this.#change(files => {
      const left: LocalFile[] = []
      const paths: string[] = []
      for (const file of files) {
        if (!file.madeFor?.includes(projectId)) left.push(file)
        else if (file.madeFor.length === 1) paths.push(file.path)
        else left.push({ ...file, madeFor: file.madeFor.filter(id => id !== projectId) })
      }
      return [left, paths]
    })
  }

  async #read<Kind extends LocalFileKind>(path: string, kinds: readonly Kind[]): Promise<Answer<ReadFile<Kind>>> {
    const { disk, engine } = this.#deps
    const name = disk.nameOf(path)
    const kind = kindOf(name, kinds)
    if (kind === undefined) return refuse({ code: kinds.every(known => known === "Recording") ? "NotAVideo" : "NotUsable", fileName: name })
    const found = await disk.look(path)
    if (!found) return refuse({ code: "CantBeRead", fileName: name })
    try {
      // The table pairs each kind with its own facts, which TypeScript can't follow through a type parameter.
      const facts = await FILE_KINDS[kind].read(engine, path, async () => ({ fingerprint: await disk.fingerprint(path), sizeBytes: found.sizeBytes })) as ReadFile<Kind>["facts"]
      return { ok: true, value: { kind, name, path, changedAtMs: found.changedAtMs, facts } }
    } catch (error) {
      if (error instanceof UnusableRecording) return refuse({ code: error.problem, fileName: name })
      throw error
    }
  }

  async #standingOf(file: LocalFile): Promise<LinkValue<"recordings.here">[string]> {
    if (await this.#isThere(file)) return { id: file.id, isMissing: false }
    const became = await this.#becameOf(file)
    return { id: file.id, isMissing: true, ...became && { became } }
  }

  /**
   * The picture that lies now where this one lay, as a file of its own, so nobody is shown the old one from memory. Nothing
   * when no picture lies there. No page is told that a file was added: the one that asked hears it.
   */
  async #becameOf({ kind, path, usedAtMs, madeFor }: LocalFile): Promise<Answered<"Picture"> | undefined> {
    // A file of a look is what Benevox says it is, so one that somebody changed comes again as it was.
    if (madeFor || !FILE_KINDS[kind].followsItsPlace || this.#deps.looks.holds(path)) return undefined
    // It is asked for again and again for as long as a project has the old one.
    const [found, files] = await Promise.all([this.#deps.disk.look(path), this.#deps.list.read()])
    const known = files.find(other => other.path === path && other.facts.sizeBytes === found?.sizeBytes && other.changedAtMs === found.changedAtMs)
    if (known?.kind === "Picture") return answered(known) as Answered<"Picture">
    const read = await this.#read(path, ["Picture"])
    return read.ok ? this.#keep(read.value, usedAtMs) : undefined
  }

  async #take<Kind extends LocalFileKind>(added: ReadFile<Kind>): Promise<Answered<Kind>> {
    const file = await this.#keep(added)
    this.#deps.changed()
    return file
  }

  /**
   * The same file keeps its id and what it was used for, wherever it was added from this time.
   *
   * @param usedAtMs When the file was used that a new one takes the place of.
   */
  async #keep<Kind extends LocalFileKind>(added: ReadFile<Kind>, usedAtMs?: LocalFile["usedAtMs"]): Promise<Answered<Kind>> {
    const file = await this.#change(files => {
      const known = files.find(({ kind, facts, madeFor }) => !madeFor && kind === added.kind && facts.fingerprint === added.facts.fingerprint)
      const used = known?.usedAtMs ?? usedAtMs
      const kept = { ...added, id: known?.id ?? this.#deps.newId(), ...used && { usedAtMs: used } } as LocalFile
      return [[...files.filter(other => other !== known), kept], kept]
    })
    return answered(file) as Answered<Kind>
  }

  /** Looks closer only when the file isn't as it was: a program may have touched it without changing it. */
  async #isThere(file: LocalFile): Promise<boolean> {
    const { disk } = this.#deps
    const found = await disk.look(file.path)
    if (!found) return false
    if (found.sizeBytes === file.facts.sizeBytes && found.changedAtMs === file.changedAtMs) {
      await this.#deps.looks.used(file.path)
      return true
    }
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

/** What a page hears of a file: everything but where it is, and when it was touched and used. */
export function answered(file: LocalFile): Answered<LocalFileKind> {
  const { id, name: fileName } = file
  switch (file.kind) {
    case "Recording":
      return { kind: "Video", id, fileName, ...file.facts }
    case "Picture":
      return { kind: "Picture", id, fileName, ...file.facts }
    case "Sound":
      return { kind: "Sound", id, fileName, ...file.facts }
    case "Font":
    case "Library":
    case "Model":
    case "Data":
      return { kind: file.kind, id, fileName, ...file.facts }
  }
}
