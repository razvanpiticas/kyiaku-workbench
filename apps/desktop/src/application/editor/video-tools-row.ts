import type { Result, ToolsState, VideoToolsEvent } from "@workbench/contracts"

import type { VideoTools } from "./video-tools.ts"

/** Remembers on this computer that a page of the product once asked for the video tools. */
export interface AskedForTools {
  wasAsked(): Promise<boolean>
  rememberAsked(): Promise<void>
}

interface VideoToolsRowDependencies {
  readonly tools: VideoTools
  readonly asked: AskedForTools
  /** True while the product that edits videos confirms the member. */
  readonly admits: () => boolean
  readonly publish: (event: VideoToolsEvent) => void
  readonly failed: (error: unknown) => void
}

/**
 * The video tools in Workbench's own Settings. They are named there only to a confirmed member of the product that edits
 * videos, and only once they are on this computer or a page of the product asked for them. Nobody else reads of them.
 */
export class VideoToolsRow {
  readonly #deps: VideoToolsRowDependencies
  #wasAsked: boolean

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
    const { tools, admits } = this.#deps
    const isThere = admits() && (this.#wasAsked || tools.state.installed !== null)
    return { type: "videoTools", ...isThere && { tools: tools.state } }
  }

  /** The tools changed, or who is signed in. */
  changed(): void {
    this.#deps.publish(this.state)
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

  remove(): Promise<Result<ToolsState>> {
    return this.#shown().remove()
  }

  #shown(): VideoTools {
    if (this.state.tools === undefined) throw new Error("The video tools aren't offered to this member")
    return this.#deps.tools
  }
}
