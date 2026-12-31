import { UPDATE_PROBLEM, type Failure, type PageTools, type Result, type SignedFile } from "@workbench/contracts"

import { isNewer } from "../../domain/versions.ts"
import { UpdateFailure } from "../updates.ts"

/** The video tools that are whole on this computer. */
export interface InstalledTools {
  readonly version: string
  readonly bytes: number
}

/** Where the video tools come from, and the folder they stand in. */
export interface ToolsSource {
  /** What this Workbench downloads. Its signature was checked. */
  readonly offered: Pick<SignedFile, "size" | "version">
  /** The newest version that is whole. */
  installed(): Promise<InstalledTools | undefined>
  /** Removes older versions, and whatever an earlier try left. */
  tidy(): Promise<void>
  /** Downloads what is offered beside the version that is there. A failure leaves nothing. */
  fetch(onBytes: (bytes: number) => void, signal: AbortSignal): Promise<void>
  /** Removes every version, or none when one is in use. */
  remove(): Promise<void>
}

interface VideoToolsDependencies {
  readonly source: ToolsSource
  /** An export runs, which needs the tools until it ends. */
  readonly isNeeded: () => boolean
  readonly changed: (state: PageTools) => void
  readonly failed: (step: "read" | "tidy" | "download" | "remove", error: unknown) => void
}

/** How the last try went, while nothing runs. */
type Outcome = { readonly status: "Rests" } | { readonly status: "Failed" } | { readonly status: "NoRoom", readonly missingBytes: number }
type Phase = Outcome | { readonly status: "Downloading", readonly downloadedBytes: number } | { readonly status: "Checking" }

/** The most often that a download says how far it is. */
export const PROGRESS_INTERVAL_MS = 250

/** Said when some of them stay, and when some of the finished parts that go with them do. */
export const IN_USE: Failure = { code: "denied", reason: "Some files of video editing are in use. Try again in a moment.", recovery: "retry" }

/** Said of the tools, and of the finished parts that lie beside them. */
export const NEEDED: Failure = { code: "denied", reason: "A video is being made. Wait until it is ready, or cancel it in Benevox.", recovery: "retry" }

/**
 * The programs, the speech model and the sample that edit videos on this computer. They come and go only when the
 * member says so, and an older version stays until the newer one is whole.
 */
export class VideoTools {
  readonly #deps: VideoToolsDependencies
  #installed: InstalledTools | undefined
  #phase: Phase = { status: "Rests" }
  #running: { readonly stop: AbortController, readonly done: Promise<void> } | undefined
  #isRemoving = false
  #isLeaving = false

  private constructor(deps: VideoToolsDependencies, installed: InstalledTools | undefined) {
    this.#deps = deps
    this.#installed = installed
  }

  static async open(deps: VideoToolsDependencies): Promise<VideoTools> {
    const tools = new VideoTools(deps, await look(deps))
    await tools.#tidy()
    return tools
  }

  get state(): PageTools {
    const { offered: { version, size } } = this.#deps.source
    const phase = this.#phase
    return {
      status: phase.status === "Rests" ? this.#installed ? "Installed" : "NotInstalled" : phase.status,
      installed: this.#installed?.version ?? null,
      offered: version,
      downloadBytes: size,
      installedBytes: this.#installed?.bytes ?? 0,
      downloadedBytes: phase.status === "Downloading" ? phase.downloadedBytes : phase.status === "Checking" ? size : 0,
      missingBytes: phase.status === "NoRoom" ? phase.missingBytes : 0,
    }
  }

  get isDownloading(): boolean {
    return this.#running !== undefined
  }

  /** Begins the download, unless it runs already or nothing newer is offered. */
  install(): PageTools {
    const { version } = this.#deps.source.offered
    if (this.#running || this.#isRemoving || this.#isLeaving || this.#installed && !isNewer(version, this.#installed.version)) return this.state
    const stop = new AbortController()
    this.#show({ status: "Downloading", downloadedBytes: 0 })
    this.#running = { stop, done: this.#download(stop.signal).then(outcome => {
      this.#running = undefined
      this.#show(outcome)
    }) }
    return this.state
  }

  /** Answers once nothing of the download is left. */
  async stop(): Promise<PageTools> {
    this.#running?.stop.abort()
    await this.#running?.done
    return this.state
  }

  async remove(): Promise<Result<PageTools>> {
    if (this.#deps.isNeeded()) return { ok: false, error: NEEDED }
    await this.stop()
    this.#isRemoving = true
    await this.#deps.source.remove().catch((error: unknown) => this.#deps.failed("remove", error))
    // What could be removed is gone, also when the rest is in use.
    this.#installed = await look(this.#deps)
    this.#isRemoving = false
    this.#show({ status: "Rests" })
    return this.#installed ? { ok: false, error: IN_USE } : { ok: true, value: this.state }
  }

  /** Workbench closes, which ends the download too. */
  async dispose(): Promise<void> {
    this.#isLeaving = true
    await this.stop()
  }

  async #download(signal: AbortSignal): Promise<Outcome> {
    const { source, failed } = this.#deps
    try {
      await source.fetch(this.#progress(), signal)
      this.#installed = await source.installed()
      await this.#tidy()
      return { status: "Rests" }
    } catch (error) {
      if (signal.aborted) return { status: "Rests" }
      failed("download", error)
      const missingBytes = error instanceof UpdateFailure && error.problem === UPDATE_PROBLEM.space ? error.missingBytes ?? 0 : 0
      return missingBytes > 0 ? { status: "NoRoom", missingBytes } : { status: "Failed" }
    }
  }

  /** What can't be removed yet only takes room, and the next start tries again. An export goes on with the tools it began with. */
  async #tidy(): Promise<void> {
    if (this.#deps.isNeeded()) return
    await this.#deps.source.tidy().catch((error: unknown) => this.#deps.failed("tidy", error))
  }

  #progress(): (bytes: number) => void {
    let shownAt = Date.now()
    return bytes => {
      if (bytes >= this.#deps.source.offered.size) return this.#show({ status: "Checking" })
      if (Date.now() - shownAt < PROGRESS_INTERVAL_MS) return
      shownAt = Date.now()
      this.#show({ status: "Downloading", downloadedBytes: bytes })
    }
  }

  #show(phase: Phase): void {
    this.#phase = phase
    this.#deps.changed(this.state)
  }
}

/** Looks at what is there. A folder that can't be read counts as empty: Workbench goes on all the same. */
async function look({ source, failed }: VideoToolsDependencies): Promise<InstalledTools | undefined> {
  return source.installed().catch((error: unknown) => {
    failed("read", error)
    return undefined
  })
}
