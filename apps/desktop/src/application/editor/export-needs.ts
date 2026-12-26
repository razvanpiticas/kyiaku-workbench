import type { ExportOrder } from "@workbench/contracts"

import type { Work } from "./export-pace.ts"
import { planOf } from "./export-plan.ts"
import type { ExportStore, FinishedFiles } from "./export-ports.ts"
import { expectedSizes, largestSizes, roomFor, type ExportSizes, type Making, type Room } from "./export-size.ts"
import { cleanedVoicesOf, soundOf, type ExportSoundParts } from "./export-sound.ts"
import { soundPartCount, soundPartsToMake } from "./film-sound-parts.ts"
import type { KeptParts } from "./kept-parts.ts"
import type { VoiceCleaning } from "./voice-cleaning.ts"

const MS_PER_SECOND = 1000

interface ExportNeedsParts extends ExportSoundParts {
  readonly store: Pick<ExportStore, "freeBytes" | "isOnDiskOf">
  readonly files: Pick<FinishedFiles, "freeBytes">
  readonly kept: Pick<KeptParts, "open" | "find" | "canGiveWay">
  readonly voices: Pick<VoiceCleaning, "isDone" | "nameOf" | "whenDone">
}

/** What of an order says how much there is to make. */
export type OrderedFilm = Pick<ExportOrder, "width" | "height" | "frameRate" | "frames" | "bitsPerSecond" | "stretches" | "sound" | "loudness">

/** What an export takes with what is here now. */
export interface ExportNeed {
  readonly work: Work
  readonly framesToDraw: number
  readonly sizes: ExportSizes
  /** Of all of its parts that are known: they don't give way. */
  readonly keys: readonly string[]
}

/** Reckons what an export would take, or takes: what of it still has to be made, how large that gets, and what room there is. */
export class ExportNeeds {
  readonly #parts: ExportNeedsParts

  constructor(parts: ExportNeedsParts) {
    this.#parts = parts
  }

  async of(film: OrderedFilm): Promise<ExportNeed> {
    await this.#parts.kept.open()
    const sound = await this.#soundPartsToMake(film)
    const making = this.#making(film, sound.count / soundPartCount(lengthMsOf(film)))
    const sizes = expectedSizes(film, making)
    return { work: { Pictures: making.framesToDraw * film.width * film.height, Sound: sound.count, Writing: sizes.fileBytes }, framesToDraw: making.framesToDraw, sizes, keys: [...film.stretches.flatMap(({ key }) => key ?? []), ...sound.keys] }
  }

  async roomFor({ sizes, keys }: Pick<ExportNeed, "sizes" | "keys">, path: string): Promise<Room> {
    const { store, files, kept } = this.#parts
    const [ownBytes, targetBytes, isSameDisk] = await Promise.all([store.freeBytes(), files.freeBytes(path), store.isOnDiskOf(path)])
    return roomFor(sizes, { ownBytes, targetBytes: targetBytes ?? 0, isSameDisk, givingWayBytes: kept.canGiveWay(keys) })
  }

  /** What is missing for a film that turns out as large as it can get, whatever is here of its sound. */
  async mostMissing(film: OrderedFilm, path: string): Promise<number> {
    // All of its sound counts as new, so what is here of it counts as room. Asking which that is would need the files that are heard.
    return (await this.roomFor({ sizes: largestSizes(film, this.#making(film, 1)), keys: film.stretches.flatMap(({ key }) => key ?? []) }, path)).missingBytes
  }

  #making(film: OrderedFilm, soundShare: number): Making {
    const { kept } = this.#parts
    const plan = planOf(film, key => kept.find(key) !== undefined)
    const missing = plan.filter(({ from }) => from === "Drawn")
    // The same pictures twice in one film are drawn once.
    const drawn = [...new Map(missing.map(stretch => [stretch.key ?? stretch.index, stretch])).values()]
    return {
      keptBytes: plan.reduce((sum, { key, from }) => sum + (from === "Kept" && key !== undefined ? kept.find(key)?.bytes ?? 0 : 0), 0),
      missingFrames: missing.reduce((sum, { uses }) => sum + uses, 0), framesToDraw: drawn.reduce((sum, { frames }) => sum + frames, 0), soundShare,
    }
  }

  /** A voice that isn't clean yet was never heard in a part that is here. */
  async #soundPartsToMake({ sound, loudness, ...film }: OrderedFilm): ReturnType<typeof soundPartsToMake> {
    const { recordings, voices, kept } = this.#parts
    const cleaned = await cleanedVoicesOf(sound, recordings)
    const lengthMs = lengthMsOf(film)
    if (!(await Promise.all(cleaned.map(voice => voices.isDone(...voice)))).every(isDone => isDone)) return { count: soundPartCount(lengthMs), keys: [] }
    return soundPartsToMake({ sounds: await soundOf(sound, this.#parts, new AbortController().signal), lengthMs, loudness }, key => kept.find(key))
  }
}

function lengthMsOf({ frames, frameRate }: Pick<OrderedFilm, "frames" | "frameRate">): number {
  return frames * MS_PER_SECOND / frameRate
}
