import type { Encoding, ExportOrder } from "@workbench/contracts"
import { z } from "zod"

import type { ExportSound } from "./export-sound.ts"
import { corrected, type HeardLift, type Loudness } from "./film-loudness.ts"
import { placeOf, type KeptPart, type KeptParts, type PlacedPart } from "./kept-parts.ts"
import type { SoundPartFacts, SoundPartJob, VideoEngine } from "./video-engine.ts"

type Line = SoundPartJob["sounds"][number]["lines"][number]

/** A part of the sound is this much of a film: 2,850 pieces of AAC, and 608 values of loudness. */
const PART_MS = 60_800
/** What is heard so near to a part has a say in it: its limiter still hears what came before, and its encoder what comes after. */
const BESIDE_MS = 2_000
/** A sound without lines of its own comes in and goes out over this, so that no join is heard as a click. */
const FADE_MS = 10
/** What the page reckoned from the files is nearly always right. If not, the sound is made again, at most this often. */
const MOST_AGAIN = 2
const PARTS_IN_A_MILLION = 1_000_000

/** What stands beside a kept part of a sound in the list of the parts. */
const aboutSchema = z.object({ energy: z.array(z.number()), peakDb: z.number().nullable() })

interface FilmSoundPartsDependencies {
  readonly engine: Pick<VideoEngine, "soundPart" | "effectMemoryMs">
  readonly kept: Pick<KeptParts, "find" | "unfinished" | "keep" | "forget" | "hold" | "use">
  /** The project that uses the parts. */
  readonly project: string
  /** Where a part lies that isn't kept, by its number. */
  readonly files: { sound(index: number): string, move(from: string, to: string): Promise<void> }
}

type SoundFormat = Pick<SoundPartJob, "isPcm" | "forJoin">

/** The MP4 writer takes finished AAC. Other films are joined from lossless sound and encoded then. */
export function soundFormatOf(encoding: Encoding): SoundFormat {
  if (encoding === "Mp4FullColour" || encoding === "Mp4Hdr") return { isPcm: true, forJoin: "Aac" }
  if (encoding === "WebM") return { isPcm: true, forJoin: "Opus" }
  return { isPcm: encoding !== "Mp4" }
}

interface FilmSound extends Pick<ExportOrder, "loudness" | "groups" | "effects" | "soundFromMs">, SoundFormat {
  readonly sounds: readonly ExportSound[]
  readonly lengthMs: number
}

/** One part as it is made: what the engine is told, but for the file, and what it is known by. */
interface OrderedPart {
  readonly job: Omit<SoundPartJob, "file">
  readonly key: string
}

type HeardPart = Pick<SoundPartFacts, "energy" | "peakDb">
type MadePart = PlacedPart & HeardPart

export interface SoundWork {
  /** So many parts have to be made, and with every try so many more. */
  more(parts: number): void
  /** One of them was made. */
  did(): void
  /** A part of the film is here. The last one waits until all of them are as loud together as they should be. */
  there(index: number, part: PlacedPart): void
  /** They aren't, so all of them come anew. */
  anew(): void
}

/** How many parts a film's sound has. */
export function soundPartCount(lengthMs: number): number {
  return Math.ceil(lengthMs / PART_MS)
}

/** Which part is heard at a moment of the film, and when it begins. */
export function soundPartAt(atMs: number): { readonly index: number, readonly startsMs: number } {
  const index = Math.floor(atMs / PART_MS)
  return { index, startsMs: index * PART_MS }
}

/**
 * The sound of one film, in parts that are made several at once and kept like the pictures. What stands before a change is the
 * same as before. What stands behind a cut is made again: a piece of AAC is 21.3 ms long, and a cut can have any length.
 */
export class FilmSoundParts {
  readonly #deps: FilmSoundPartsDependencies
  readonly #letGo: (() => void)[] = []
  /** The parts of the last try. */
  #ordered: readonly OrderedPart[] = []

  constructor(deps: FilmSoundPartsDependencies) {
    this.#deps = deps
  }

  /** What the parts are kept by that the film is made of. */
  get keys(): readonly string[] {
    return this.#ordered.map(({ key }) => key)
  }

  /** Makes what isn't kept, and tells every part as soon as it is here. Mostly the first try is right, and the file is written meanwhile. */
  async make(film: FilmSound, signal: AbortSignal, work: SoundWork): Promise<void> {
    for (let now = firstTry(film); ;) {
      const { made, last } = await this.#makeAll(await orderedParts(film.sounds, film.lengthMs, now.loudness, film, this.#deps.engine), signal, work)
      const next = nextTry(film, now, made)
      if (!next) {
        last()
        return
      }
      work.anew()
      now = next
    }
  }

  /** Makes a part again that is damaged or gone. */
  async again(index: number, signal: AbortSignal): Promise<PlacedPart> {
    const part = this.#ordered[index]
    if (!part) throw new Error(`The film's sound has no part ${index}`)
    await this.#deps.kept.forget([part.key])
    return this.#makeOne(part, index, signal)
  }

  /** From now on the kept parts may go. */
  letGo(): void {
    for (const letGo of this.#letGo.splice(0)) letGo()
  }

  /** @returns All parts in the film's order, and what tells the last one that came. */
  async #makeAll(ordered: readonly OrderedPart[], signal: AbortSignal, work: SoundWork): Promise<{ readonly made: readonly MadePart[], readonly last: () => void }> {
    const { kept, project } = this.#deps
    this.#ordered = ordered
    this.#letGo.push(kept.hold(this.keys))
    kept.use(project, this.keys)
    // Two parts in which the same is heard, such as nothing at all, are one file.
    const making = new Map<string, Promise<MadePart>>()
    work.more(missingOf(ordered, key => kept.find(key)).size)
    let missing = ordered.length
    let last = (): void => undefined
    const all = ordered.map(async (part, index) => {
      const being = making.get(part.key) ?? this.#partOf(part, index, signal, work)
      making.set(part.key, being)
      const made = await being
      const tell = () => work.there(index, made)
      missing -= 1
      if (missing === 0) last = tell
      else tell()
      return made
    })
    try {
      return { made: await Promise.all(all), last }
    } finally {
      // Whoever makes the same parts next would write into the same files.
      await Promise.allSettled(all)
    }
  }

  async #partOf(part: OrderedPart, index: number, signal: AbortSignal, work: SoundWork): Promise<MadePart> {
    const here = this.#deps.kept.find(part.key)
    if (here) return { ...here, ...heardIn(here) }
    const made = await this.#makeOne(part, index, signal)
    work.did()
    return made
  }

  async #makeOne({ job, key }: OrderedPart, index: number, signal: AbortSignal): Promise<MadePart> {
    const { engine, kept, project, files } = this.#deps
    const ending = job.isPcm ? "wav" : "aac"
    const { energy, peakDb, ...written } = await engine.soundPart({ ...job, file: await kept.unfinished(key, ending) }, signal)
    const placed = await placeOf({ ...written, key, ending, project, about: JSON.stringify({ energy, peakDb }) }, kept, files.sound(index), files.move)
    return { ...placed, energy, peakDb }
  }
}

/**
 * How many parts of a film's sound an export makes with what is here now, and what it is made of as far as that is known: how loud
 * all of it gets shows only once every part of a try is here.
 */
export async function soundPartsToMake(film: FilmSound, find: (key: string) => KeptPart | undefined, engine?: Pick<VideoEngine, "effectMemoryMs">): Promise<{ readonly count: number, readonly keys: readonly string[] }> {
  const keys: string[] = []
  for (let now = firstTry(film); ;) {
    const ordered = await orderedParts(film.sounds, film.lengthMs, now.loudness, film, engine)
    keys.push(...ordered.map(({ key }) => key))
    const count = missingOf(ordered, find).size
    if (count > 0) return { count, keys }
    const next = nextTry(film, now, ordered.flatMap(({ key }) => find(key) ?? []).map(heardIn))
    if (!next) return { count, keys }
    now = next
  }
}

interface Try {
  readonly loudness: Loudness | null
  readonly heard?: HeardLift
  /** How many more there may be. */
  readonly again: number
}

function firstTry({ loudness }: FilmSound): Try {
  return { loudness: loudness ? { liftDb: loudness.liftDb, turnedDownDb: 0 } : null, again: MOST_AGAIN }
}

/** Nothing when the film is right, or as right as it gets. */
function nextTry({ loudness: wanted }: FilmSound, { loudness, again, heard }: Try, made: readonly HeardPart[]): Try | undefined {
  const next = wanted && loudness && again > 0 ? corrected(loudness, made, wanted, heard) : undefined
  return next && { ...next, again: again - 1 }
}

function missingOf(ordered: readonly OrderedPart[], find: (key: string) => KeptPart | undefined): Set<string> {
  return new Set(ordered.map(({ key }) => key).filter(key => !find(key)))
}

function heardIn({ about }: KeptPart): HeardPart {
  return aboutSchema.parse(JSON.parse(about))
}

/** The parts of a film's sound. Their keys name everything that decides how they come out, but for the engine itself: another one empties the store. */
export async function orderedParts(sounds: readonly ExportSound[], lengthMs: number, loudness: Loudness | null, { groups, effects, isPcm, forJoin, soundFromMs }: Pick<FilmSound, "groups" | "effects" | "soundFromMs"> & SoundFormat = {}, engine?: Pick<VideoEngine, "effectMemoryMs">): Promise<OrderedPart[]> {
  const memory = (chain?: ExportOrder["effects"]) => chain?.length ? engine?.effectMemoryMs?.(chain) ?? lengthMs : 0
  const groupMs = Object.values(groups ?? {}).reduce((most, group) => Math.max(most, memory(group.effects)), 0)
  const soundMs = sounds.reduce((most, sound) => Math.max(most, memory(sound.effects)), 0)
  const memoryMs = soundMs + groupMs + memory(effects)
  const hasEffects = !!groups || !!effects?.length || sounds.some(sound => sound.effects?.length)
  return Promise.all(Array.from({ length: soundPartCount(lengthMs) }, async (_, index) => {
    const offsetMs = index * PART_MS
    const atMs = (soundFromMs ?? 0) + offsetMs
    const partMs = Math.min(PART_MS, lengthMs - offsetMs)
    // Keep a whole number of the 100 ms rows in which the engine gives the loudness back.
    const leadMs = BESIDE_MS + Math.ceil(Math.min(memoryMs, atMs) / 100) * 100
    // The encoder hears a little beyond each part. Only the two edges of the selected film fade.
    const nearEdge = offsetMs === 0 || lengthMs - offsetMs - partMs < BESIDE_MS
    const edges = soundFromMs !== undefined && nearEdge ? { fromMs: -offsetMs, toMs: lengthMs - offsetMs } : undefined
    const extra = { ...edges && { edges }, ...hasEffects && { groups, effects, partFromMs: atMs, leadMs }, ...isPcm && { isPcm }, ...loudness && forJoin && { forJoin } }
    const heard = sounds.flatMap(sound => heardBeside(sound, atMs, partMs, leadMs))
    const named = heard.map(({ name, placed }) => [name, placed])
    return {
      job: { sounds: heard.map(({ place, placed }) => ({ ...place, ...placed })), lengthMs: partMs, loudness, ...extra },
      key: await digestOf(JSON.stringify(hasEffects || isPcm || edges ? [partMs, loudness, named, extra] : [partMs, loudness, named])),
    }
  }))
}

type Placed = Omit<SoundPartJob["sounds"][number], "path" | "kind" | "track">

/** What of a sound is heard in a part and just beside it, by the part's own time. */
function heardBeside({ name, path, kind, track, startMs, endMs, atMs: soundAtMs, clockPpm = 0, lines, effects, group, isOnlyWhereVoiceIs }: ExportSound, atMs: number, partMs: number, leadMs: number): { readonly name: string, readonly place: Pick<ExportSound, "path" | "kind" | "track">, readonly placed: Placed }[] {
  const soundToMs = soundAtMs + endMs - startMs
  const [fromMs, toMs] = [Math.max(soundAtMs, atMs - leadMs), Math.min(soundToMs, atMs + partMs + BESIDE_MS)]
  if (fromMs >= toMs) return []
  const inPart = (line: Line) => lineBetween(line, fromMs, toMs).map(([ms, share, bend]): Line[number] =>
    bend === undefined ? [ms - atMs, share] : [ms - atMs, share, bend])
  const placed = {
    fromMs: fromMs - atMs, toMs: toMs - atMs, fileFromMs: startMs + (fromMs - soundAtMs) * (1 + clockPpm / PARTS_IN_A_MILLION), clockPpm,
    lines: (lines ?? [fadesOf(soundAtMs, soundToMs)]).map(inPart),
    effects, group, isOnlyWhereVoiceIs: isOnlyWhereVoiceIs && inPart(isOnlyWhereVoiceIs),
    ...(effects?.length ? { effectFromMs: soundAtMs - atMs } : {}),
  }
  return [{ name, place: { path, kind, track }, placed }]
}

/** What a line of loudness says between two moments, without what it says elsewhere: that may change, and the part stays the same. */
function lineBetween(line: Line, fromMs: number, toMs: number): Line {
  // Cutting a bend in two and bending the halves would give two different curves. Keep its original ends.
  if (line.some(point => point[2])) {
    const first = Math.max(0, line.findLastIndex(([ms]) => ms <= fromMs))
    const last = line.findIndex(([ms]) => ms >= toMs)
    return line.slice(first, last < 0 ? undefined : last + 1)
  }
  // Of a jump at the very beginning the later point counts, and of one at the very end the earlier one.
  return [
    [fromMs, shareAt(fromMs, line.findLast(([ms]) => ms <= fromMs), line.find(([ms]) => ms > fromMs))],
    ...line.filter(([ms]) => ms > fromMs && ms < toMs),
    [toMs, shareAt(toMs, line.findLast(([ms]) => ms < toMs), line.find(([ms]) => ms >= toMs))],
  ]
}

/** How much is heard between two points of a line. It is level before its first one and after its last one. */
function shareAt(atMs: number, before: Line[number] | undefined, after: Line[number] | undefined): number {
  if (!before || !after) {
    const only = before ?? after
    if (!only) throw new Error("A line of loudness has no point")
    return only[1]
  }
  return before[1] + (after[1] - before[1]) * (atMs - before[0]) / (after[0] - before[0])
}

/** How much of a sound without lines of its own is heard. One that is too short to reach its full loudness turns back in its middle. */
function fadesOf(fromMs: number, toMs: number): Line {
  const fadeMs = Math.min(FADE_MS, (toMs - fromMs) / 2)
  const share = fadeMs / FADE_MS
  return [[fromMs, 0], [fromMs + fadeMs, share], [toMs - fadeMs, share], [toMs, 0]]
}

async function digestOf(text: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, "0")).join("")
}
