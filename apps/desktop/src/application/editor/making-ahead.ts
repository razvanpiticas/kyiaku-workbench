import type { LinkEvent, LinkInput } from "@workbench/contracts"

import type { CopiedRecordings } from "./copied-recordings.ts"
import { DrawnStretches } from "./drawn-stretches.ts"
import { drawnOnce, planOf } from "./export-plan.ts"
import type { KeptParts } from "./kept-parts.ts"
import type { PagePort, VideoEngine, WrittenPart } from "./video-engine.ts"

type Offer = LinkInput<"ahead.begin">

interface MakingAheadDependencies {
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures">
  readonly kept: Pick<KeptParts, "open" | "find" | "use" | "unfinished" | "keep" | "discard">
  readonly copied: Pick<CopiedRecordings, "of">
  /** Whether something runs that somebody waits for. All of that goes first. */
  readonly isBusy: () => boolean
  /** How much is free where the parts lie. */
  readonly freeBytes: () => Promise<number>
  /** Tells one page which stretches it draws. */
  readonly tell: (page: object, event: Extract<LinkEvent, { kind: "stretches" | "ahead" }>) => void
  /** Nothing is drawn any more, for now or for good. */
  readonly rested: () => void
  readonly failed: (error: unknown) => void
}

/** A film that a page offered. */
interface Standing {
  readonly offer: Offer
  /** The page draws it, and no other can. */
  readonly page: object
  readonly drawn: DrawnStretches
}

/** Parts are only time saved, so they never take the last room of a disk. */
const LEAST_FREE_BYTES = 10_000_000_000
/** Nobody says when a disk fills up or gets room again. */
const LOOK_AGAIN_MS = 60_000

/**
 * Makes the parts of a film that aren't here yet, before anybody asks for its file. The page offers its film while the founder
 * rests, and draws what is missing of it, as for an export. That needs no line, no window that stays awake and no word about it:
 * whatever somebody waits for goes first, and it goes on when that is over.
 */
export class MakingAhead {
  readonly #deps: MakingAheadDependencies
  #standing: Standing | undefined
  /** An offer can be played even after its last stretch was made. */
  #playable: { readonly page: object, readonly id: string, readonly keys: Set<string> } | undefined
  /** Stops what is drawn now. */
  #stop: AbortController | undefined
  #working: Promise<void> = Promise.resolve()
  #watch: NodeJS.Timeout | undefined

  constructor(deps: MakingAheadDependencies) {
    this.#deps = deps
  }

  /** Takes the place of an earlier offer. */
  begin(offer: Offer, page: object): void {
    this.#forget()
    this.#playable = offer.tellsKept ? { page, id: offer.id, keys: new Set() } : undefined
    const { engine, kept, tell } = this.#deps
    this.#standing = {
      offer, page,
      drawn: new DrawnStretches({
        pictures: offer, engine, givesWay: true, takesOne: false,
        framesOf: index => stretchOf(offer, index).frames,
        fileOf: index => kept.unfinished(stretchOf(offer, index).key, "h264"),
        ask: (indexes, needsPictures) => tell(page, { kind: "stretches", exportId: offer.id, indexes: [...indexes], needsPictures }),
      }),
    }
    this.#watch = setInterval(() => this.look(), LOOK_AGAIN_MS)
    this.look()
  }

  /** Nothing more of an offer is wanted, or of whichever stands when none is named. What is whole stays. */
  stop(id?: string, keepsPlaying = false): void {
    if (id === undefined || this.#standing?.offer.id === id) this.#forget()
    if (!keepsPlaying && (id === undefined || this.#playable?.id === id)) this.#playable = undefined
  }

  /** Only a stretch already offered to this very page. A file may since have gone to make room. */
  part(page: object, key: string): string | undefined {
    const current = this.#playable
    return current?.page === page && current.keys.has(key) ? this.#deps.kept.find(key)?.file : undefined
  }

  /** A page is gone. */
  left(page: object): void {
    if (this.#standing?.page === page) this.#forget()
    if (this.#playable?.page === page) this.#playable = undefined
  }

  /** Something that goes first may have begun, or ended. */
  look(): void {
    if (this.#deps.isBusy()) {
      this.#stop?.abort(new Error("Something else goes first"))
      return
    }
    const standing = this.#standing
    if (!standing || this.#stop) return
    const stop = new AbortController()
    this.#stop = stop
    this.#working = this.#make(standing, stop).catch((error: unknown) => {
      if (stop.signal.aborted) return
      this.#deps.failed(error)
      // It would only fail again. The next change of the film is another try.
      this.#forget(standing)
    }).then(() => {
      this.#stop = undefined
      this.#deps.rested()
      // Whatever stopped it may be over by now, and another film may be offered.
      if (stop.signal.aborted) this.look()
    })
  }

  /** For whoever goes first: resolves once nothing is drawn here any more, and no file of it is still written. */
  async makeWay(): Promise<void> {
    this.look()
    await this.#working
  }

  /** Everything ends, until a page offers a film again. */
  async stopAll(): Promise<void> {
    this.stop()
    await this.#working
  }

  /** What the page had under way may be lost, as after the computer slept. */
  askAgain(): void {
    this.#standing?.drawn.askAgain()
  }

  /** Takes pieces of a stretch that the page encoded, as `Exports` does. False when they aren't wanted. */
  async take(id: string, index: number, pieces: AsyncIterable<Uint8Array>, at?: number): Promise<boolean> {
    return await this.#drawnOf(id)?.take(index, pieces, at) ?? false
  }

  async port(id: string, index: number): Promise<PagePort | undefined> {
    return this.#drawnOf(id)?.port(index)
  }

  async drawn(id: string, index: number, isDrawn: boolean, isMakeshift = false): Promise<boolean> {
    const drawn = this.#drawnOf(id)
    return isDrawn ? await drawn?.done(index, isMakeshift) ?? false : drawn?.failed(index) ?? false
  }

  #drawnOf(id: string): DrawnStretches | undefined {
    return this.#standing?.offer.id === id ? this.#standing.drawn : undefined
  }

  /** @param only Leaves the one that stands when it is another. */
  #forget(only = this.#standing): void {
    if (!only || this.#standing !== only) return
    clearInterval(this.#watch)
    this.#standing = undefined
    this.#stop?.abort(new Error("The film isn't offered any more"))
  }

  /** Makes what is missing. Without room on the disk it makes nothing, and looks again later. */
  async #make(standing: Standing, stop: AbortController): Promise<void> {
    const { kept, copied } = this.#deps
    const { offer, offer: { projectId, stretches }, drawn } = standing
    const keys = stretches.map(({ key }) => key)
    await kept.open()
    stop.signal.throwIfAborted()
    kept.use(projectId, keys)
    const began = Date.now()
    let frames = 0
    const report = (index?: number) => {
      const current = this.#playable
      if (!current || current.id !== offer.id || this.#standing !== standing) return
      if (index === undefined) {
        current.keys.clear()
        for (const key of new Set(keys)) if (kept.find(key)) current.keys.add(key)
      } else {
        const stretch = stretchOf(offer, index)
        current.keys.add(stretch.key)
        frames += stretch.frames
      }
      const ready = keys.flatMap((key, index) => current.keys.has(key) ? [index] : [])
      this.#deps.tell(current.page, { kind: "ahead", id: offer.id, kept: ready, share: ready.length / keys.length, msAPicture: frames ? Math.max(0, Date.now() - began) / frames : 0 })
    }
    report()
    if (!await this.#hasRoom()) return
    stop.signal.throwIfAborted()
    // What a recording has as it should be needs no making.
    const sources = await copied.of(stretches)
    stop.signal.throwIfAborted()
    const missing = drawnOnce(planOf(offer, key => kept.find(key) !== undefined, sources)).map(({ index }) => index)
    await drawn.draw(missing, stop.signal, async (index, { isMakeshift, ...written }) => {
      stop.signal.throwIfAborted()
      // Whoever exports has it drawn again, and hears then that something stands in it.
      if (isMakeshift) await kept.discard(stretchOf(offer, index).key, "h264")
      else if (!await this.#keep(offer, index, written, keys)) this.#forget(standing)
      else {
        report(index)
        if (!await this.#hasRoom()) stop.abort(new Error("The disk is nearly full"))
      }
    })
    this.#forget(standing)
  }

  /** False when the parts of this film alone are all that may be kept: then no more of it is worth making. */
  async #keep(offer: Offer, index: number, written: WrittenPart, keys: readonly string[]): Promise<boolean> {
    const { kept } = this.#deps
    const { key } = stretchOf(offer, index)
    if (await kept.keep({ ...written, key, ending: "h264", project: offer.projectId, about: "" }, keys)) return true
    await kept.discard(key, "h264")
    return false
  }

  async #hasRoom(): Promise<boolean> {
    return await this.#deps.freeBytes() >= LEAST_FREE_BYTES
  }
}

function stretchOf({ stretches }: Offer, index: number): { readonly key: string, readonly frames: number } {
  const stretch = stretches[index]
  if (!stretch) throw new Error(`The film that was offered has no stretch ${index}`)
  const { key, fromFrame, toFrame, frames = toFrame - fromFrame } = stretch
  return { key, frames }
}
