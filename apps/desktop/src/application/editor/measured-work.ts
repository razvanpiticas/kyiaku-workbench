/** How much was done over how long. */
export interface Measured {
  readonly ms: number
  readonly done: number
}

/** What an export did of one kind of work, and how long that took, without what lay between. */
export class MeasuredWork {
  #all: Measured = { ms: 0, done: 0 }
  /** From when on the recent part of it counts, and all that was done since. */
  readonly #recent: Measured[] = [this.#all]
  #times = 0
  readonly #recentMs: number

  /** @param recentMs Over how long the recent part goes. */
  constructor(recentMs: number) {
    this.#recentMs = recentMs
  }

  /** Something was done, and took so long. */
  add(ms: number, amount: number): void {
    this.#all = { ms: this.#all.ms + ms, done: this.#all.done + amount }
    this.#times += 1
    this.#recent.push(this.#all)
    while ((this.#recent[1]?.ms ?? Infinity) <= this.#all.ms - this.#recentMs) this.#recent.shift()
  }

  /** All of it. */
  get all(): Measured {
    return this.#all
  }

  get recent(): Measured {
    const [from = this.#all] = this.#recent
    return { ms: this.#all.ms - from.ms, done: this.#all.done - from.done }
  }

  /** How long one usually took. */
  get usualMs(): number {
    return this.#times === 0 ? 0 : this.#all.ms / this.#times
  }
}
