const WHOLE = 100
const MS_PER_SECOND = 1000
/** An export stands still when its next share takes this many times as long as the ones before it, and at least so long. */
const STILL_SHARES = 3
const STILL_MS = 10_000

/** Says how far an export is, and how long it still takes. Nothing is promised before the first share is done, and while it stands still. */
export class ExportProgress {
  readonly #tell: (percentDone: number, secondsLeft: number | null) => void
  readonly #startedAt = Date.now()
  readonly #clock: ReturnType<typeof setInterval>
  #share = 0
  #shareCount = 0
  /** When the last share was done. */
  #lastAt = this.#startedAt
  /** How long it stood still, which says nothing about the shares to come. */
  #stillMs = 0
  /** How much of that it waited for something else. */
  #waitedMs = 0
  #isWaiting = false
  /** When it will be done, by what the share took so far. */
  #readyAt: number | undefined

  constructor(tell: (percentDone: number, secondsLeft: number | null) => void) {
    this.#tell = tell
    // The time left goes down between two shares too.
    this.#clock = setInterval(() => { if (this.#isWaiting || this.#readyAt !== undefined) this.#say() }, MS_PER_SECOND)
  }

  /** How long it has taken. */
  get seconds(): number {
    return Math.max(1, (Date.now() - this.#startedAt) / MS_PER_SECOND)
  }

  /** How long of that it worked. */
  get workSeconds(): number {
    return Math.max(1, (Date.now() - this.#startedAt - this.#waitedMs) / MS_PER_SECOND)
  }

  /** Waits for something that others do. Meanwhile nobody knows how long it still takes, and that time counts for nothing. */
  async waitFor<T>(work: Promise<T>): Promise<T> {
    const from = Date.now()
    this.#isWaiting = true
    try {
      return await work
    } finally {
      const waited = Date.now() - from
      this.#isWaiting = false
      this.#waitedMs += waited
      this.#stillMs += waited
      this.#lastAt += waited
      if (this.#readyAt !== undefined) this.#readyAt += waited
    }
  }

  /** So much of 100 is done. An export that begins anew is at 0 again. */
  reached(share: number): void {
    const before = Math.round(this.#share)
    if (this.#standsStill) this.#stillMs += Date.now() - this.#lastAt - this.#usualMs
    this.#share = share
    this.#shareCount += 1
    this.#lastAt = Date.now()
    const gone = this.#lastAt - this.#startedAt - this.#stillMs
    this.#readyAt = share === 0 ? undefined : this.#lastAt + gone / share * (WHOLE - share)
    if (Math.round(share) !== before) this.#say()
  }

  end(): void {
    clearInterval(this.#clock)
  }

  /** What a share took until now. */
  get #usualMs(): number {
    return this.#shareCount === 0 ? 0 : (this.#lastAt - this.#startedAt - this.#stillMs) / this.#shareCount
  }

  /** The page that draws may be gone for a while: the site shows a page that has no videos, or the sign-in. */
  get #standsStill(): boolean {
    return this.#shareCount > 0 && Date.now() - this.#lastAt > Math.max(STILL_MS, this.#usualMs * STILL_SHARES)
  }

  #say(): void {
    const readyAt = this.#isWaiting || this.#standsStill ? undefined : this.#readyAt
    this.#tell(Math.round(this.#share), readyAt === undefined ? null : Math.max(0, Math.round((readyAt - Date.now()) / MS_PER_SECOND)))
  }
}
