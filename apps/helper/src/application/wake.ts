import { repeat } from "./repeat.ts"

export const LOOK_INTERVAL_MS = 30_000

/** When the desktop wants to be started without its window. */
export interface WakeTimes {
  /** Nothing comes back when no routine runs on this computer. */
  next(): Promise<Date | undefined>
}

/** Workbench itself, as the member installed it. */
export interface Program {
  /** Starts it without its window. Resolves when it ended, and rejects when it failed. */
  run(): Promise<void>
}

interface WakeDependencies {
  readonly times: WakeTimes
  readonly program: Program
  readonly now: () => Date
  readonly failed: (error: unknown) => void
}

/** So many failures in a row mean that this helper can start nothing any more, for example because its desktop session ended. */
export const MAX_FAILURES = 3

/** Starts Workbench when the time for it came. It decides nothing about a routine and never has two starts at once. */
export class Wake {
  readonly #deps: WakeDependencies
  #isRunning = false
  #failures = 0

  constructor(deps: WakeDependencies) {
    this.#deps = deps
  }

  /** Looks until it is stopped. A helper that can't start Workbench any more ends, so that it doesn't keep the next one away. */
  stay(stopped: AbortSignal): Promise<void> {
    return repeat(() => this.look(), LOOK_INTERVAL_MS, stopped)
  }

  /** Rejects once Workbench failed too often. */
  async look(): Promise<void> {
    if (this.#failures >= MAX_FAILURES) throw new Error("Workbench can't be started any more")
    if (this.#isRunning) return
    // Windows refuses to read a file at the moment in which it is replaced. The next look finds the time.
    const at = await this.#deps.times.next().catch((error: unknown) => {
      this.#deps.failed(error)
      return undefined
    })
    // Another look can have come first while this one was reading.
    if (at === undefined || at > this.#deps.now() || this.#isRunning) return
    this.#isRunning = true
    void this.#deps.program.run().then(() => { this.#failures = 0 }, (error: unknown) => {
      this.#failures += 1
      this.#deps.failed(error)
    }).finally(() => { this.#isRunning = false })
  }
}
