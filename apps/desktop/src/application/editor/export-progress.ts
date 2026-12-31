import { BEGIN_SECONDS, BESIDE_SOUND, BESIDE_SOUND_WITHOUT_CHIP, CHECK_SECONDS, type ExportPace, type Paces, type Work, type WorkKind } from "./export-pace.ts"
import { MeasuredWork, type Measured } from "./measured-work.ts"

const WHOLE = 100
/** Said until the file has its name. */
const NEARLY = 99
const MS_PER_SECOND = 1000
/** Pictures stand still when the next ones take this many times as long as those before, and at least so long: the page that draws may be gone for a while. */
const STILL_TIMES = 3
const STILL_MS = 10_000
/** So long after the first pictures came nobody knows their pace: nothing was looked up before they were wanted, and a video chip only wakes. */
const BEGINS_MS = 3_000
/** Where the pictures take at least so long, and so many times as long as the sound, that waits until then. Some films begin far more slowly beside it. */
const [LONG_DRAWING_S, FAR_LONGER] = [30, 2]
/** And never longer than this: the page that draws may be gone. */
const SOUND_BEGINS_MS = 10_000
/** What comes next is reckoned with what was measured last: the computer may have become busier meanwhile, or the film fuller. */
const RECENT_MS = 30_000
/** Beside the sound less of it counts, because some films still come slowly when that begins. */
const RECENT_BESIDE_MS = 6_000
/** What was measured over so long counts in place of what is remembered. */
const MEASURED_MS: Work = { Pictures: 3_000, Sound: 3_000, Writing: 3_000 }
/** And it is remembered itself after this much. A changed title is drawn at a third of the pace of a whole film, because the beginning takes its time, so it says nothing about the next film. */
const LEARNT_MS: Work = { Pictures: 10_000, Sound: 2_000, Writing: 2_000 }

interface ExportProgressParts {
  readonly pace: Pick<ExportPace, "secondsOf" | "secondsToDraw" | "paceOf">
  /** How much is to be made, until the export says it. */
  readonly expected: Work
  readonly sceneSeconds?: (paces: Partial<Paces>) => number
  /** How much of 100 each kind is. Without it they count by how long they take. */
  readonly shares?: Work
  readonly tell: (percentDone: number, secondsLeft: number | null) => void
}

/** One kind of work. */
interface Lane {
  readonly kind: WorkKind
  total: number
  /** Whether the total is only what was expected. */
  isExpected: boolean
  done: number
  /** When something of it was done last, or could begin, by the export's own clock. */
  lastAtMs: number
}

/**
 * Says how far an export is, and how long it still takes. Each kind of work goes on at its own pace: first at the one that is
 * remembered, and soon at the one that is seen. Its clock stands while the computer sleeps, and while nobody can go on.
 */
export class ExportProgress {
  readonly #parts: ExportProgressParts
  readonly #lanes: Readonly<Record<WorkKind, Lane>>
  readonly #startedAt = Date.now()
  readonly #ticks: ReturnType<typeof setInterval>
  /** Why the clock stands. */
  readonly #stops = new Set<"Sleeps" | "Waits">()
  #stoppedAt = 0
  #stoodMs = 0
  #fellAsleepAt = 0
  #sleptMs = 0
  #share = 0
  /** What is measured of the pictures, those beside the sound apart: they take longer. */
  readonly #beside = new MeasuredWork(RECENT_BESIDE_MS)
  #alone = new MeasuredWork(RECENT_MS)
  /** From when on they say something. */
  #measuredFromMs: number | undefined
  /** The share of their pace that pictures keep beside the sound, until this film says its own. */
  #usuallyBesideSound = BESIDE_SOUND
  readonly #soundMayBegin = Promise.withResolvers<undefined>()
  readonly #sound = new MeasuredWork(RECENT_MS)
  /** Nothing as long as the file may wait for its pictures or its sound. */
  #writing: MeasuredWork | undefined

  constructor(parts: ExportProgressParts) {
    this.#parts = parts
    const lane = (kind: WorkKind): Lane => ({ kind, total: parts.expected[kind], isExpected: true, done: 0, lastAtMs: BEGIN_SECONDS * MS_PER_SECOND })
    this.#lanes = { Pictures: lane("Pictures"), Sound: lane("Sound"), Writing: lane("Writing") }
    // The time left goes down between two pieces of work too.
    this.#ticks = setInterval(() => {
      this.#letSoundBegin()
      this.#say()
    }, MS_PER_SECOND)
  }

  /** How long it has taken, without the computer's sleep. */
  get seconds(): number {
    return Math.max(1, (Date.now() - this.#startedAt - this.#sleptMs) / MS_PER_SECOND)
  }

  /** The paces of this export, of all that there was enough of. */
  get paces(): Partial<Paces> {
    return this.#pacesOf(LEARNT_MS, work => work.all)
  }

  /** There is so much to do, and every time after the first so much more. */
  more(kind: WorkKind, amount: number): void {
    const lane = this.#lanes[kind]
    // Nothing of it was under way until now. Of the sound all first parts begin now, and none of them is there soon.
    if (leftOf(lane) === 0 || kind === "Sound") lane.lastAtMs = Math.max(lane.lastAtMs, this.#clockMs)
    if (kind === "Pictures" && leftOf(lane) === 0) this.#measuredFromMs = undefined
    // How fast they came before it says little: some video chips go on at two thirds of what they begin with.
    if (kind === "Sound" && lane.isExpected) this.#alone = new MeasuredWork(RECENT_MS)
    lane.total = lane.isExpected ? amount : lane.total + amount
    lane.isExpected = false
    // Something is missing again, as in a second making, so the file waits for that. The next export is not reckoned by such a wait.
    if (kind !== "Writing" && amount > 0) this.#writing = undefined
    this.#reckon()
  }

  /** From now on the engine encodes the pictures, because no video chip does. */
  drawsWithoutChip(): void {
    this.#usuallyBesideSound = BESIDE_SOUND_WITHOUT_CHIP
  }

  /** Resolves when the sound may begin. The file is there no later for the wait. */
  async soundMayBegin(): Promise<void> {
    this.#letSoundBegin()
    await this.#soundMayBegin.promise
  }

  /** So much was done. */
  did(kind: WorkKind, amount: number): void {
    const lane = this.#lanes[kind]
    // A scene can legitimately need tens of seconds for a single frame, even when its preview was fast.
    // Count that time as drawing. Explicit waits and sleep still stop the clock.
    if (!this.#parts.sceneSeconds && this.#standsStill) this.#stoodMs += this.#clockMs - this.#lanes.Pictures.lastAtMs - this.#usualMs
    const fromMs = lane.lastAtMs
    lane.done += amount
    lane.lastAtMs = this.#clockMs
    if (kind === "Pictures") {
      this.#measuredFromMs ??= lane.lastAtMs + BEGINS_MS
      const longScene = this.#parts.sceneSeconds && lane.lastAtMs - fromMs >= BEGINS_MS
      if (longScene || lane.lastAtMs >= this.#measuredFromMs) this.#measurePictures(fromMs, amount)
    } else if (kind === "Sound") this.#sound.add(this.#clockMs - fromMs, amount)
    else if (this.#writing) this.#writing.add(this.#clockMs - fromMs, amount)
    // The file is written at its own pace only once nothing else is missing.
    else if (leftOf(this.#lanes.Pictures) + leftOf(this.#lanes.Sound) === 0) this.#writing = new MeasuredWork(RECENT_MS)
    this.#letSoundBegin()
    this.#reckon()
  }

  /** Waits for something that others do. Meanwhile nobody knows how long it still takes, and that time counts for nothing. */
  async waitFor<T>(work: Promise<T>): Promise<T> {
    this.#stop("Waits")
    try {
      return await work
    } finally {
      this.#goOn("Waits")
    }
  }

  sleeps(): void {
    if (this.#stops.has("Sleeps")) return
    this.#fellAsleepAt = Date.now()
    this.#stop("Sleeps")
  }

  wakes(): void {
    if (!this.#stops.has("Sleeps")) return
    this.#sleptMs += Date.now() - this.#fellAsleepAt
    this.#goOn("Sleeps")
  }

  end(): void {
    clearInterval(this.#ticks)
  }

  /** Pictures that were begun at that moment are there. Those during which the sound ended count for both, by how long each was. */
  #measurePictures(fromMs: number, amount: number): void {
    const { Sound } = this.#lanes
    const tookMs = this.#clockMs - fromMs
    if (!Sound.isExpected && leftOf(Sound) > 0) {
      this.#beside.add(tookMs, amount)
      return
    }
    const besideMs = Math.min(tookMs, Math.max(0, Sound.isExpected ? 0 : Sound.lastAtMs - fromMs))
    const besideWork = besideMs * this.#usuallyBesideSound
    const beside = besideMs === 0 ? 0 : amount * besideWork / (besideWork + tookMs - besideMs)
    if (besideMs > 0) this.#beside.add(besideMs, beside)
    this.#alone.add(tookMs - besideMs, amount - beside)
  }

  /** For how long somebody worked on it. */
  get #clockMs(): number {
    return (this.#stops.size > 0 ? this.#stoppedAt : Date.now()) - this.#startedAt - this.#stoodMs
  }

  #stop(why: "Sleeps" | "Waits"): void {
    if (this.#stops.size === 0) this.#stoppedAt = Date.now()
    this.#stops.add(why)
  }

  #goOn(why: "Sleeps" | "Waits"): void {
    this.#stops.delete(why)
    if (this.#stops.size === 0) this.#stoodMs += Date.now() - this.#stoppedAt
  }

  /** How long the next pictures usually take. */
  get #usualMs(): number {
    return Math.max(this.#beside.usualMs, this.#alone.usualMs)
  }

  get #standsStill(): boolean {
    const pictures = this.#lanes.Pictures
    return leftOf(pictures) > 0 && this.#clockMs - pictures.lastAtMs > Math.max(STILL_MS, this.#usualMs * STILL_TIMES)
  }

  #letSoundBegin(): void {
    const { Pictures, Sound } = this.#lanes
    const { pace } = this.#parts
    const isLong = pace.secondsOf("Pictures", leftOf(Pictures)) >= Math.max(LONG_DRAWING_S, pace.secondsOf("Sound", leftOf(Sound)) * FAR_LONGER)
    if (!isLong || this.#clockMs >= Math.min(SOUND_BEGINS_MS, this.#measuredFromMs ?? Infinity)) this.#soundMayBegin.resolve(undefined)
  }

  /** The paces that say something about what is still to come. */
  get #pacesNow(): Partial<Paces> {
    return this.#pacesOf(MEASURED_MS, work => work.recent)
  }

  /** @param leastMs What was measured over a shorter time says nothing. @param of Which part of what was measured counts. */
  #pacesOf(leastMs: Work, of: (work: MeasuredWork) => Measured): Partial<Paces> {
    const seen = (kind: WorkKind, work: MeasuredWork | undefined) => work && this.#paceOf(kind, of(work), leastMs[kind])
    const beside = seen("Pictures", this.#beside)
    const paces: Readonly<Record<WorkKind, number | undefined>> = {
      Pictures: seen("Pictures", this.#alone) ?? (beside && beside / this.#usuallyBesideSound),
      // Its parts come in whole rounds, so all of them count.
      Sound: this.#paceOf("Sound", this.#sound.all, leastMs.Sound),
      Writing: seen("Writing", this.#writing),
    }
    return Object.fromEntries(Object.entries(paces).filter(([, pace]) => pace !== undefined))
  }

  /** The share of their pace that pictures keep beside the sound of this film. */
  #besideSound({ Pictures: alone }: Partial<Paces>): number {
    const beside = this.#paceOf("Pictures", this.#beside.recent, MEASURED_MS.Pictures)
    return alone === undefined || beside === undefined ? this.#usuallyBesideSound : Math.min(1, beside / alone)
  }

  #paceOf(kind: WorkKind, { ms, done }: Measured, leastMs: number): number | undefined {
    return done > 0 && ms >= leastMs ? this.#parts.pace.paceOf(kind, done, ms / MS_PER_SECOND) : undefined
  }

  /** How long one kind still takes. What is under way of it was begun with the last piece that was done, or with what it waited for. */
  #secondsLeftOf(lane: Lane, seconds: number, sinceMs = lane.lastAtMs): number {
    return Math.max(0, seconds - Math.max(0, this.#clockMs - Math.max(sinceMs, lane.lastAtMs)) / MS_PER_SECOND)
  }

  get #secondsLeft(): number {
    const { Pictures, Sound, Writing } = this.#lanes
    const { pace } = this.#parts
    const paces = this.#pacesNow
    // The file goes no further than its pictures and its sound, so until both are there it may just wait for them.
    const isHeldUp = leftOf(Pictures) + leftOf(Sound) > 0
    const toWrite = pace.secondsOf("Writing", leftOf(Writing), paces)
    const writing = isHeldUp ? toWrite : this.#secondsLeftOf(Writing, toWrite, Math.max(Pictures.lastAtMs, Sound.lastAtMs))
    const sound = this.#secondsLeftOf(Sound, pace.secondsOf("Sound", leftOf(Sound), paces))
    const sceneSeconds = this.#parts.sceneSeconds?.(paces) ?? 0
    const making = Math.max(this.#secondsLeftOf(Pictures, pace.secondsToDraw(leftOf(Pictures), sound, paces, this.#besideSound(paces)) + sceneSeconds), sound, writing)
    const isMade = leftOf(Pictures) + leftOf(Sound) + leftOf(Writing) === 0
    const checkedFor = isMade ? (this.#clockMs - Math.max(Pictures.lastAtMs, Sound.lastAtMs, Writing.lastAtMs)) / MS_PER_SECOND : 0
    return making + Math.max(0, CHECK_SECONDS - checkedFor)
  }

  /** What has to be made again was counted before, so the share waits until it is reached again. */
  #reckon(): void {
    const before = Math.round(this.#share)
    const paces = this.#pacesNow
    const [sum, all] = Object.values(this.#lanes).reduce(([done, whole], { kind, total, done: made }) => {
      const weight = this.#parts.shares?.[kind] ?? this.#parts.pace.secondsOf(kind, total, paces)
      return [done + weight * (total === 0 ? 1 : Math.min(1, made / total)), whole + weight]
    }, [0, 0])
    // Preview timings can greatly underestimate a scene in the finished file. Sound alone cannot
    // bring it near completion while almost all the pictures are still to come.
    const { Pictures } = this.#lanes
    const limit = this.#parts.sceneSeconds && leftOf(Pictures) > 0 ? Pictures.done / Pictures.total : 1
    const share = all === 0 ? 0 : Math.min(limit, sum / all)
    this.#share = Math.max(this.#share, Math.min(NEARLY, share * WHOLE))
    if (Math.round(this.#share) !== before) this.#say()
  }

  #say(): void {
    const isKnown = this.#stops.size === 0 && !this.#standsStill
    this.#parts.tell(Math.round(this.#share), isKnown ? Math.round(this.#secondsLeft) : null)
  }
}

function leftOf({ total, done }: Lane): number {
  return Math.max(0, total - done)
}
