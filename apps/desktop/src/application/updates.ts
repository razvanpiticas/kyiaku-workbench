import {
  UPDATE_PROBLEM, type Bundles, type Failure, type Release, type Update, type UpdateEvent, type UpdateProblem,
} from "@workbench/contracts"

import { failing, isNewer, prepared, relevant, replacement } from "../domain/versions.ts"

type Known = Omit<Bundles, "schema">

/** Where signed releases come from. */
export interface ReleaseSource {
  /** The newest release for this computer, once its signature was checked. */
  latest(signal: AbortSignal): Promise<Release>
  /** Downloads, verifies and unpacks a release, and checks that its helper belongs to it. */
  prepare(release: Release, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<void>
}

/** The versions kept beside the installed one. */
export interface UpdateStore {
  /** Waits for a new version that is still being tried. */
  change(transition: (known: Known) => Known, signal: AbortSignal): Promise<Known>
  /** Removes the files of every version that isn't known any more. */
  tidy(known: Known): Promise<void>
  /** Removes what a failed download left of one version. */
  discard(version: string): Promise<void>
}

/** An expected problem with a signed download: a new version of Workbench, or the video tools. */
export class UpdateFailure extends Error {
  readonly problem: UpdateProblem
  /** What the disk lacks, when its room is the problem. Not positive when others gave room back meanwhile. */
  readonly missingBytes: number | undefined

  constructor(problem: UpdateProblem, message: string, { missingBytes, ...options }: ErrorOptions & { readonly missingBytes?: number } = {}) {
    super(message, options)
    this.problem = problem
    this.missingBytes = missingBytes
  }
}

interface UpdatesDependencies {
  /** The version that is running. */
  readonly version: string
  readonly source: ReleaseSource
  readonly store: UpdateStore
  readonly publish: (event: UpdateEvent) => void
  readonly failed: (step: "check" | "download" | "tidy" | "record", error: unknown) => void
}

export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

/**
 * Brings new releases to this computer. They are downloaded by themselves and wait for a restart. One that failed
 * waits for the member's Retry, and the running version never changes here.
 */
export class Updates {
  readonly #deps: UpdatesDependencies
  readonly #leaving = new AbortController()
  #update: Update = { status: "checking" }
  #running: Promise<void> | undefined
  /** The member asked for another attempt at a version that failed. */
  #again = false

  constructor(deps: UpdatesDependencies) {
    this.#deps = deps
  }

  get state(): UpdateEvent {
    return { type: "update", version: this.#deps.version, update: this.#update }
  }

  /** Looks for a release now and from time to time while the window is open. */
  watch(): void {
    if (this.#leaving.signal.aborted) return
    void this.#run()
    const timer = setInterval(() => void this.#run(), CHECK_INTERVAL_MS)
    this.#leaving.signal.addEventListener("abort", () => clearInterval(timer), { once: true })
  }

  /** Joins what is already running, and has it fetch a version that failed before. */
  retry(): Promise<void> {
    this.#again = true
    // The running check may still show the old failure.
    if (this.#running && this.#update.status === "failed") this.#publish({ status: "checking" })
    return this.#run()
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    await this.#running
  }

  #run(): Promise<void> {
    this.#running ??= this.#check()
      .catch((error: unknown) => {
        if (this.#leaving.signal.aborted) return
        this.#deps.failed("check", error)
        this.#publish({ status: "failed", failure: this.#explain(problemOf(error)) })
      })
      .finally(() => {
        this.#running = undefined
        this.#again = false
      })
    return this.#running
  }

  async #check(): Promise<void> {
    const { version, store } = this.#deps
    const signal = this.#leaving.signal
    const known = await store.change(current => relevant(current, version), signal)
    this.#publish(this.#again ? { status: "checking" } : this.#waiting(known) ?? { status: "checking" })
    // Files that can't be removed yet only take space, and the next check tries again.
    await store.tidy(known).catch((error: unknown) => this.#deps.failed("tidy", error))
    const release = await this.#latest(known)
    if (!release) return
    const proven = replacement(known, version)
    if (!isNewer(release.version, proven ?? version)) return this.#publish(proven === undefined ? { status: "current" } : { status: "ready", version: proven })
    if (known.next === release.version) return this.#publish({ status: "ready", version: release.version })
    if (known.failed?.version === release.version && !this.#again) return this.#publish(this.#failure(known.failed))
    await this.#download(release)
  }

  /** Without an answer the member keeps what was known before. */
  async #latest(known: Known): Promise<Release | undefined> {
    const signal = this.#leaving.signal
    try {
      return await this.#deps.source.latest(signal)
    } catch (error) {
      signal.throwIfAborted()
      this.#deps.failed("check", error)
      const problem = problemOf(error)
      this.#publish(this.#waiting(known) ?? (problem === UPDATE_PROBLEM.interrupted
        ? { status: "unchecked" }
        : { status: "failed", failure: this.#explain(problem) }))
      return undefined
    }
  }

  async #download(release: Release): Promise<void> {
    const { source, store, failed } = this.#deps
    const { version } = release
    const signal = this.#leaving.signal
    try {
      await store.change(known => failing(known, version, UPDATE_PROBLEM.interrupted), signal)
      this.#publish({ status: "downloading", version })
      await source.prepare(release, fraction => this.#progress(version, fraction), signal)
      await store.change(known => prepared(known, version), signal)
      this.#publish({ status: "ready", version })
    } catch (error) {
      // Half a version can fill the disk, so it goes at once instead of at the next check.
      await store.discard(version).catch((left: unknown) => failed("tidy", left))
      // Leaving in the middle is already on record.
      signal.throwIfAborted()
      failed("download", error)
      const problem = problemOf(error)
      await store.change(known => failing(known, version, problem), signal).catch((unsaved: unknown) => {
        signal.throwIfAborted()
        // A full disk can refuse the record too. The member still has to learn the cause.
        failed("record", unsaved)
      })
      this.#publish(this.#failure({ version, problem }))
    }
  }

  /** What the member can act on before this check says anything new. */
  #waiting(known: Known): Update | undefined {
    const { next, failed } = known
    if (next === undefined && failed) return this.#failure(failed)
    const version = next ?? replacement(known, this.#deps.version)
    return version === undefined ? undefined : { status: "ready", version }
  }

  #failure({ version, problem }: NonNullable<Known["failed"]>): Update {
    return { status: "failed", version, failure: this.#explain(problem, version) }
  }

  #explain(problem: UpdateProblem, version?: string): Failure {
    const retry = (code: Failure["code"], reason: string): Failure => ({ code, reason, recovery: "retry" })
    switch (problem) {
      case UPDATE_PROBLEM.interrupted: return retry("offline", "The download was interrupted.")
      case UPDATE_PROBLEM.unverified: return retry("invalid", "The download isn’t a verified Workbench release, so it wasn’t used.")
      case UPDATE_PROBLEM.space: return retry("denied", "There isn’t enough free disk space for the update.")
      case UPDATE_PROBLEM.refused: return retry("denied", "This computer didn’t let Workbench save the update.")
      case UPDATE_PROBLEM.start: return retry("uncertain", `${version ?? "The new version"} didn’t start, so ${this.#deps.version} was kept.`)
      case UPDATE_PROBLEM.unexpected: return retry("uncertain", "The update couldn’t be prepared.")
    }
  }

  #progress(version: string, fraction: number): void {
    const progress = Math.floor(fraction * 100) / 100
    if (this.#update.status === "downloading" && this.#update.progress === progress) return
    this.#publish({ status: "downloading", version, progress })
  }

  #publish(update: Update): void {
    this.#update = update
    this.#deps.publish(this.state)
  }
}

function problemOf(error: unknown): UpdateProblem {
  return error instanceof UpdateFailure ? error.problem : UPDATE_PROBLEM.unexpected
}
