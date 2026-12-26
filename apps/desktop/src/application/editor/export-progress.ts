import { BEGIN_SECONDS, CHECK_SECONDS, type ExportPace, type Paces, type Work, type WorkKind } from "./export-pace.ts"

const WHOLE = 100
/** Said until the file has its name. */
const NEARLY = 99
const MS_PER_SECOND = 1000
/** Pictures stand still when the next ones take this many times as long as those before, and at least so long: the page that draws may be gone for a while. */
const STILL_TIMES = 3
const STILL_MS = 10_000
/** What was measured over so long counts more than what is remembered. */
const MEASURED_MS: Work = { Pictures: 3_000, Sound: 3_000, Writing: 3_000 }
/** And it is remembered itself after this much. A changed title is drawn at a third of the pace of a whole film, because the beginning takes its time, so it says nothing about the next film. */
const LEARNT_MS: Work = { Pictures: 10_000, Sound: 2_000, Writing: 2_000 }
/** How much slower a film is drawn beside its sound depends on the film too. So as long as what is measured was drawn beside it, what the exports before did counts as much as so long of measuring. */
const REMEMBERED_MS = 5_000
/** What comes next is reckoned with what was measured last: the computer may have become busier meanwhile, or the film fuller. */
const RECENT_MS = 30_000

interface ExportProgressParts {
  readonly pace: Pick<ExportPace, "secondsOf" | "secondsToDraw" | "paceOf" | "besideSound" | "drawnBefore">
  /** How much is to be made, until the export says it. */
  readonly expected: Work
  /** How much of 100 each kind is. Without it they count by how long they take. */
  readonly shares?: Work
  readonly tell: (percentDone: number, secondsLeft: number | null) => void
}

/** One kind of work. Its times are those of the export's own clock. */
interface Lane {
  readonly kind: WorkKind
  total: number
  /** Whether the total is only what was expected. */
  isExpected: boolean
  done: number
  /** When something of it was done last, or could begin. */
  lastAtMs: number
  /** What is measured of it, once that says something about the rest. */
  measured: Measured | undefined
}

interface Measured extends Mark {
  times: number
  /** Where the recent part of it begins, and all that was done since. */
  readonly recent: Mark[]
}

/** How much was done at a moment. */
interface Mark {
  readonly atMs: number
  readonly done: number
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
  /** When the last pictures came before all of the sound was made, and how much was drawn by then. */
  #soundMade: Mark | undefined

  constructor(parts: ExportProgressParts) {
    this.#parts = parts
    const lane = (kind: WorkKind): Lane => ({ kind, total: parts.expected[kind], isExpected: true, done: 0, lastAtMs: BEGIN_SECONDS * MS_PER_SECOND, measured: undefined })
    this.#lanes = { Pictures: lane("Pictures"), Sound: lane("Sound"), Writing: lane("Writing") }
    // The time left goes down between two pieces of work too.
    this.#ticks = setInterval(() => this.#say(), MS_PER_SECOND)
  }

  /** How long it has taken, without the computer's sleep. */
  get seconds(): number {
    return Math.max(1, (Date.now() - this.#startedAt - this.#sleptMs) / MS_PER_SECOND)
  }

  /** The paces of this export, of all that there was enough of. */
  get paces(): Partial<Paces> {
    return { ...this.#pacesOver(LEARNT_MS, measured => measured), ...this.#drawingPaces(LEARNT_MS.Pictures, measured => measured, (_, made) => made) }
  }

  /** There is so much to do, and every time after the first so much more. */
  more(kind: WorkKind, amount: number): void {
    const lane = this.#lanes[kind]
    lane.total = lane.isExpected ? amount : lane.total + amount
    lane.isExpected = false
    // Something is missing again, as in a second making, so the file waits for that. The next export is not reckoned by such a wait.
    if (kind !== "Writing" && amount > 0) this.#lanes.Writing.measured = undefined
    // All of the sound's first parts begin now, and none of them is there soon.
    if (kind === "Sound") {
      this.#soundMade = undefined
      lane.measured ??= { atMs: this.#clockMs, done: 0, times: 0, recent: [] }
      lane.lastAtMs = Math.max(lane.lastAtMs, this.#clockMs)
    }
    this.#reckon()
  }

  /** So much was done. */
  did(kind: WorkKind, amount: number): void {
    const lane = this.#lanes[kind]
    if (this.#standsStill) this.#stoodMs += this.#clockMs - this.#lanes.Pictures.lastAtMs - this.#usualMs
    lane.done += amount
    lane.lastAtMs = this.#clockMs
    // By their own time: a few of them may be there long before the sound is, and nothing was drawn since.
    if (kind === "Sound" && leftOf(lane) === 0) this.#soundMade = { atMs: this.#lanes.Pictures.lastAtMs, done: this.#lanes.Pictures.done }
    if (lane.measured) markOf(lane, lane.measured)
    // The first pictures wait for whatever begins. And the file is written at its own pace only once nothing else is missing.
    else if (kind !== "Writing" || leftOf(this.#lanes.Pictures) + leftOf(this.#lanes.Sound) === 0) lane.measured = { atMs: lane.lastAtMs, done: lane.done, times: 0, recent: [] }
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
    const { measured, lastAtMs } = this.#lanes.Pictures
    return !measured || measured.times === 0 ? 0 : (lastAtMs - measured.atMs) / measured.times
  }

  get #standsStill(): boolean {
    const pictures = this.#lanes.Pictures
    return leftOf(pictures) > 0 && this.#clockMs - pictures.lastAtMs > Math.max(STILL_MS, this.#usualMs * STILL_TIMES)
  }

  /** The paces that say something about what is still to come. */
  get #pacesNow(): Partial<Paces> {
    const recent = (measured: Measured) => measured.recent.at(0) ?? measured
    const { measured } = this.#lanes.Pictures
    // Some pictures take far longer than others, so the last ones beside the sound count too, by what they would have been without it.
    const asAlone = (since: Mark, made: Mark) => ({ atMs: since.atMs, done: made.done - (made.done - since.done) / this.#parts.pace.besideSound })
    const drawing = this.#drawingPaces(MEASURED_MS.Pictures, recent, asAlone)
    return { ...this.#pacesOver(MEASURED_MS, recent), ...drawing, ...drawing.Pictures !== undefined && { Pictures: this.#withWhatWasBefore(drawing.Pictures, measured && recent(measured)) } }
  }

  /** The pace of drawing as this export shows it, and what it was before too while that comes from beside the sound. */
  #withWhatWasBefore(shown: number, since: Mark | undefined): number {
    const { Pictures: { lastAtMs }, Sound } = this.#lanes
    const before = this.#parts.pace.drawnBefore
    if (before === undefined || !since || leftOf(Sound) === 0 && since.atMs >= (this.#soundMade?.atMs ?? 0)) return shown
    const measuredMs = lastAtMs - since.atMs
    return (shown * measuredMs + before * REMEMBERED_MS) / (measuredMs + REMEMBERED_MS)
  }

  /** @param from From when on it counts. */
  #pacesOver(leastMs: Work, from: (measured: Measured) => Mark): Partial<Paces> {
    const { Sound, Writing } = this.#lanes
    return Object.fromEntries([Sound, Writing].flatMap(({ kind, done, lastAtMs, measured }) => {
      const pace = measured && this.#paceBetween(kind, from(measured), { atMs: lastAtMs, done }, leastMs[kind])
      return pace === undefined ? [] : [[kind, pace] as const]
    }))
  }

  /**
   * The same for pictures. As long as the sound is made they are drawn at a share of their pace, so what they do then says only with that share what they will do.
   *
   * @param aloneFrom From when on their pace alone counts, when the sound was done after `from`.
   */
  #drawingPaces(leastMs: number, from: (measured: Measured) => Mark, aloneFrom: (since: Mark, made: Mark) => Mark): Partial<Paces> {
    const { Pictures: { measured, done, lastAtMs }, Sound } = this.#lanes
    if (!measured) return {}
    const [since, now, made] = [from(measured), { atMs: lastAtMs, done }, this.#soundMade]
    const isBeside = leftOf(Sound) > 0
    const beside = made ? this.#paceBetween("Pictures", measured, made, leastMs) : isBeside ? this.#paceBetween("Pictures", since, now, leastMs) : undefined
    const alone = isBeside ? undefined : this.#paceBetween("Pictures", made && made.atMs > since.atMs ? aloneFrom(since, made) : since, now, leastMs)
    if (alone !== undefined) return { Pictures: alone, ...beside !== undefined && { BesideSound: Math.min(1, beside / alone) } }
    return beside === undefined ? {} : { Pictures: beside / this.#parts.pace.besideSound }
  }

  /** Nothing when too little was done, or over too short a time. */
  #paceBetween(kind: WorkKind, from: Mark, to: Mark, leastMs: number): number | undefined {
    const [amount, ms] = [to.done - from.done, to.atMs - from.atMs]
    return amount > 0 && ms >= leastMs ? this.#parts.pace.paceOf(kind, amount, ms / MS_PER_SECOND) : undefined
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
    const making = Math.max(this.#secondsLeftOf(Pictures, pace.secondsToDraw(leftOf(Pictures), sound, paces)), sound, writing)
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
    this.#share = Math.max(this.#share, all === 0 ? 0 : Math.min(NEARLY, sum / all * WHOLE))
    if (Math.round(this.#share) !== before) this.#say()
  }

  #say(): void {
    const isKnown = this.#stops.size === 0 && !this.#standsStill
    this.#parts.tell(Math.round(this.#share), isKnown ? Math.round(this.#secondsLeft) : null)
  }
}

/** Something was done. The parts of a sound come in whole rounds, so all of them count. */
function markOf({ kind, done, lastAtMs }: Lane, measured: Measured): void {
  measured.times += 1
  if (kind === "Sound") return
  const { recent } = measured
  recent.push({ atMs: lastAtMs, done })
  while ((recent[1]?.atMs ?? Infinity) <= lastAtMs - RECENT_MS) recent.shift()
}

function leftOf({ total, done }: Lane): number {
  return Math.max(0, total - done)
}
