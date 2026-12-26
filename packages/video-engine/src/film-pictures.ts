import { BrokenRecording } from "./broken-recording.ts"
import type { FilmParts } from "./film-parts.ts"
import { FilmSets, StretchSets, type NumberedSets } from "./h264-sets.ts"
import { beginsPicture, kindOf, UNIT, unitsOf } from "./h264-units.ts"
import type { JobInput, JobNews } from "./jobs.ts"
import { RecordingPass, type CopiedFile } from "./recording-pass.ts"
import { ProgramFailed } from "./run-program.ts"
import type { Tools } from "./tools.ts"

/** "A new picture begins." Two whole pictures in a row may have the same number, one from each encoder, and VLC would take them for one. */
const NEW_PICTURE = Buffer.from([9, 0xf0])

/** Where a film is written, something came that nobody could know before. All of it is written anew with that. */
export class BeginAnew extends Error {}

export interface FilmPicture {
  readonly units: readonly Buffer[]
  /** Whether it needs no other one. */
  readonly isWhole: boolean
  /** Its number in the film: when it is shown, and in which turn it is decoded. */
  readonly shown: number
  readonly decoded: number
  /** How much of its stretch or recording it is. */
  readonly bytes: number
}

type Ordered = JobInput<"film">["pictures"][number]

/** Copied stretches side by side, which are one run of their recording. */
interface CopiedRun {
  readonly kind: "Copied"
  /** Which stretches of the film it is. */
  readonly indexes: number[]
  readonly file: CopiedFile
  readonly fromPicture: number
  uses: number
}

/** A stretch that was drawn. */
interface PartRun {
  readonly kind: "Part"
  readonly index: number
  readonly frames: number
  readonly uses: number
}

/**
 * The pictures of a film, in the order they are decoded: out of the stretches that were drawn, each as soon as it is there, and
 * out of the recordings. A run that its recording doesn't give as its index says is told as damaged, and waited for like every
 * stretch that is drawn.
 */
export class FilmPictures {
  readonly #ordered: readonly Ordered[]
  readonly #parts: FilmParts
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #tell: (news: JobNews<"film">) => void
  readonly #sets = new FilmSets()
  readonly #passes = new Map<string, RecordingPass>()
  /** The copied stretches that are drawn after all. */
  readonly #drawn = new Set<number>()

  constructor(ordered: readonly Ordered[], parts: FilmParts, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"film">) => void) {
    this.#ordered = ordered
    this.#parts = parts
    this.#tools = tools
    this.#signal = signal
    this.#tell = tell
  }

  /** What stands in the film's head, before its pictures: every set, as far as anybody knows them, and by how many pictures a picture is decoded before it is shown, at most. */
  async known(): Promise<{ readonly sets: NumberedSets, readonly heldBack: number }> {
    const runs = this.#runs()
    let heldBack = 0
    for (const run of runs) {
      if (run.kind === "Part") continue
      const pass = await this.#passOf(run)
      this.#sets.numberOf(pass.sets.sequence, pass.sets.picture)
      heldBack = Math.max(heldBack, pass.heldBack)
    }
    // Most films are drawn by one encoder. One that comes later has the film begun anew.
    const first = runs.find(run => run.kind === "Part")
    if (first) this.#picturesOf(await this.#read(first), first.frames)
    return { sets: this.#sets.all, heldBack }
  }

  /** Rejects with `BeginAnew` when the head has to say something else. */
  async *inOrder(): AsyncGenerator<FilmPicture, void> {
    const setCount = this.#sets.count
    let from = 0
    for (const run of this.#runs()) {
      const pictures = run.kind === "Part" ? this.#drawnIn(run, from) : this.#copiedIn(run, from)
      for await (const picture of pictures) {
        if (this.#sets.count !== setCount) throw new BeginAnew()
        yield picture
      }
      from += run.uses
    }
  }

  /** Resolves once no recording is read any more. The next reading begins by itself. */
  async rest(): Promise<void> {
    await Promise.all([...this.#passes.values()].map(pass => pass.stop()))
  }

  async *#drawnIn(run: PartRun, from: number): AsyncGenerator<FilmPicture, void> {
    const stretch = await this.#read(run)
    const pictures = this.#picturesOf(stretch, run.frames).slice(0, run.uses)
    // All of it counts with its first picture: some of them the film may leave out.
    for (const [place, { units, isWhole }] of pictures.entries()) yield { units, isWhole, shown: from + place, decoded: from + place, bytes: place === 0 ? stretch.length : 0 }
  }

  async *#copiedIn(run: CopiedRun, from: number): AsyncGenerator<FilmPicture, void> {
    const pass = await this.#passOf(run)
    const { sequence, picture: pictureSet } = pass.sets
    const sets = new StretchSets(this.#sets)
    for (const set of [sequence, pictureSet]) sets.take(set)
    let decoded = from
    const pictures = pass.pictures(run.fromPicture, run.uses)
    for (;;) {
      const { value: picture } = await pictures.next().catch((error: unknown) => {
        this.#signal.throwIfAborted()
        for (const index of run.indexes) {
          this.#drawn.add(index)
          this.#tell({ kind: "Damaged", what: "Picture", index, why: whyOf(error) })
        }
        throw new BeginAnew()
      })
      if (!picture) return
      const units = picture.units.flatMap(unit => sets.take(unit) ?? [])
      yield {
        units: decoded === from ? [NEW_PICTURE, ...units] : units, isWhole: units.every(unit => kindOf(unit) === UNIT.wholeSlice),
        shown: from + picture.place - run.fromPicture, decoded, bytes: picture.bytes,
      }
      decoded += 1
    }
  }

  #read({ index }: PartRun): Promise<Buffer> {
    return this.#parts.read({ what: "Picture", index })
  }

  /** The pictures of a drawn stretch, pointing at the film's sets. */
  #picturesOf(stretch: Buffer, expected: number): Pick<FilmPicture, "units" | "isWhole">[] {
    const sets = new StretchSets(this.#sets)
    const pictures: { readonly units: Buffer[], readonly isWhole: boolean }[] = []
    for (const unit of unitsOf(stretch)) {
      const kept = sets.take(unit)
      if (!kept) continue
      if (beginsPicture(unit)) pictures.push({ units: pictures.length === 0 ? [NEW_PICTURE] : [], isWhole: kindOf(unit) === UNIT.wholeSlice })
      pictures.at(-1)?.units.push(kept)
    }
    if (pictures.length !== expected) throw new Error(`A stretch of a film has ${pictures.length} pictures in place of ${expected}`)
    return pictures
  }

  async #passOf({ file }: CopiedRun): Promise<RecordingPass> {
    const pass = this.#passes.get(file.path) ?? await RecordingPass.open(file, this.#tools, this.#signal)
    this.#passes.set(file.path, pass)
    return pass
  }

  #runs(): (PartRun | CopiedRun)[] {
    const runs: (PartRun | CopiedRun)[] = []
    for (const [index, ordered] of this.#ordered.entries()) {
      const { copied, frames, uses } = ordered
      if (!copied || this.#drawn.has(index)) {
        runs.push({ kind: "Part", index, frames, uses })
        continue
      }
      const before = runs.at(-1)
      const { fromPicture, ...file } = copied
      if (before?.kind === "Copied" && before.file.path === file.path && before.fromPicture + before.uses === fromPicture) {
        before.indexes.push(index)
        before.uses += uses
      } else runs.push({ kind: "Copied", indexes: [index], file, fromPicture, uses })
    }
    return runs
  }
}

/** Why a run can't be copied, in words that name no file. */
function whyOf(error: unknown): string {
  if (error instanceof BrokenRecording) return error.message
  if (error instanceof ProgramFailed) return "ffmpeg could not read the recording"
  // A fault of the engine's own. What it says may name a file, so only its kind is told.
  return error instanceof Error ? error.name : "unknown"
}
