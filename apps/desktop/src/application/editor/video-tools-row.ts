import type { Result, ToolsState, VideoToolsEvent } from "@workbench/contracts"

import type { KeptParts } from "./kept-parts.ts"
import type { PersonTools } from "./person-tools.ts"
import { IN_USE, type VideoTools } from "./video-tools.ts"

/** Remembers on this computer that a page of the product once asked for the video tools. */
export interface AskedForTools {
  wasAsked(): Promise<boolean>
  rememberAsked(): Promise<void>
}

interface VideoToolsRowDependencies {
  readonly tools: VideoTools
  readonly people?: Pick<PersonTools, "installedBytes" | "remove"> | undefined
  readonly kept: Pick<KeptParts, "open" | "size" | "limitBytes" | "clear">
  readonly asked: AskedForTools
  /** True while the product that edits videos confirms the member. */
  readonly admits: () => boolean
  readonly publish: (event: VideoToolsEvent) => void
  readonly failed: (error: unknown) => void
}

/**
 * The video tools in Workbench's own Settings, and what is kept of finished videos. They are named there only to a confirmed
 * member of the product that edits videos, and only once the tools are on this computer or a page of the product asked for
 * them. Nobody else reads of them.
 */
export class VideoToolsRow {
  readonly #deps: VideoToolsRowDependencies
  #wasAsked: boolean
  /** The finished parts were opened, because nobody knows before how much they take. */
  #wereOpened = false

  private constructor(deps: VideoToolsRowDependencies, wasAsked: boolean) {
    this.#deps = deps
    this.#wasAsked = wasAsked
  }

  static async open(deps: VideoToolsRowDependencies): Promise<VideoToolsRow> {
    const wasAsked = await deps.asked.wasAsked().catch((error: unknown) => {
      deps.failed(error)
      return false
    })
    return new VideoToolsRow(deps, wasAsked)
  }

  get state(): VideoToolsEvent {
    const isThere = this.#deps.admits() && (this.#wasAsked || this.#deps.tools.state.installed !== null)
    return { type: "videoTools", ...isThere && { tools: this.#tools } }
  }

  /** The tools changed, or how much the finished parts take, or who is signed in. */
  changed(): void {
    this.#deps.publish(this.state)
    this.#openParts()
  }

  /** A page of the product wants the tools. */
  pageAsked(): void {
    if (this.#wasAsked) return
    this.#wasAsked = true
    // A full disk can refuse it, and the row then only comes back with the next question.
    void this.#deps.asked.rememberAsked().catch(this.#deps.failed)
    this.changed()
  }

  install(): void {
    this.#shown().install()
  }

  async stop(): Promise<void> {
    await this.#shown().stop()
  }

  /** The finished parts go too: without the tools nobody makes a video of them. */
  async remove(): Promise<Result<ToolsState>> {
    const removed = await this.#shown().remove()
    if (!removed.ok) return removed
    const cleared = await this.#deps.kept.clear()
    return cleared.ok ? { ok: true, value: this.#tools } : { ok: false, error: IN_USE }
  }

  /** Projects, recordings and finished videos stay. */
  async clearFinishedParts(): Promise<Result<ToolsState>> {
    this.#shown()
    const cleared = await this.#deps.kept.clear()
    return cleared.ok ? { ok: true, value: this.#tools } : cleared
  }

  /** The video tools and all the founder's work stay. */
  async removePersonTools(): Promise<Result<ToolsState>> {
    this.#shown()
    const result = await this.#deps.people?.remove()
    return !result || result.ok ? { ok: true, value: this.#tools } : result
  }

  get #tools(): ToolsState {
    const { tools: { state }, kept: { size, limitBytes } } = this.#deps
    const hasParts = size !== undefined && (size > 0 || state.installed !== null)
    const personBytes = this.#deps.people?.installedBytes ?? 0
    return { ...state, ...hasParts && { finishedParts: { bytes: size, limitBytes } }, ...personBytes > 0 && { personBytes } }
  }

  #shown(): VideoTools {
    if (this.state.tools === undefined) throw new Error("The video tools aren't offered to this member")
    return this.#deps.tools
  }

  /** Not for anybody else: nothing of the product that edits videos is on the disk of a member who never used it. */
  #openParts(): void {
    if (this.#wereOpened || this.state.tools === undefined) return
    this.#wereOpened = true
    void this.#deps.kept.open().catch(this.#deps.failed)
  }
}
