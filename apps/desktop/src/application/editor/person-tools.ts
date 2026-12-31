import type { PageTools, PersonToolsState, Result } from "@workbench/contracts"

import { IN_USE, VideoTools, type ToolsSource } from "./video-tools.ts"

export interface ModelFiles {
  /** Clip models and the runtime that also runs the photograph model. */
  readonly folder: string
  readonly photograph: string | null
}

interface ModelSource extends ToolsSource {
  installedFolder(): Promise<string | undefined>
}

interface PersonToolsDependencies {
  readonly clips: ModelSource
  readonly photographs: ModelSource
  readonly photoFile: (folder: string) => string
  readonly isNeeded: () => boolean
  readonly changed: (state: PersonToolsState) => void
  readonly failed: (step: string, error: unknown) => void
}

function statusOf(state: PageTools): PersonToolsState["clips"] {
  switch (state.status) {
    case "Downloading":
    case "Checking": return "Installing"
    case "Installed": return "Ready"
    case "Failed":
    case "NoRoom": return "Failed"
    case "NotInstalled": return "Missing"
  }
}

/** The photograph download needs the runtime in the first one. They start in order under one approval. */
export class PersonTools {
  readonly #deps: PersonToolsDependencies
  readonly #clips: VideoTools
  readonly #photographs: VideoTools
  #thenPhotographs = false
  #together = false

  private constructor(deps: PersonToolsDependencies, clips: VideoTools, photographs: VideoTools) {
    this.#deps = deps
    this.#clips = clips
    this.#photographs = photographs
  }

  static async open(deps: PersonToolsDependencies): Promise<PersonTools> {
    const { failed, isNeeded } = deps
    const changed = () => tools.#changed()
    const clips = await VideoTools.open({ source: deps.clips, changed, failed, isNeeded })
    const photos = await VideoTools.open({ source: deps.photographs, changed, failed, isNeeded })
    const tools = new PersonTools(deps, clips, photos)
    return tools
  }

  get state(): PersonToolsState {
    const first = this.#clips.state
    const second = this.#photographs.state
    const clips = statusOf(first)
    const photographs = this.#thenPhotographs && clips === "Installing" ? "Installing" : statusOf(second)
    const pending = clips === "Installing" ? first : photographs === "Installing" ? second : undefined
    // Both files follow one press. Starting the second one mustn't send the progress bar back to zero.
    const bytes = this.#together ? first.downloadBytes + second.downloadBytes : pending?.downloadBytes
    const received = pending ? pending.downloadedBytes + (this.#together && clips === "Ready" ? first.downloadBytes : 0) : 0
    return {
      clips, photographs,
      share: pending && bytes ? received / bytes : clips === "Ready" && photographs !== "Failed" ? 1 : 0,
      neededBytes: first.missingBytes || second.missingBytes || null,
      clipBytes: first.downloadBytes,
      photographBytes: second.downloadBytes,
    }
  }

  get installedBytes(): number {
    return this.#clips.state.installedBytes + this.#photographs.state.installedBytes
  }

  get isDownloading(): boolean {
    return this.#clips.isDownloading || this.#photographs.isDownloading
  }

  async files(photograph: boolean): Promise<ModelFiles | undefined> {
    const folder = await this.#deps.clips.installedFolder()
    if (!folder) return undefined
    if (!photograph) return { folder, photograph: null }
    const model = await this.#deps.photographs.installedFolder()
    return model ? { folder, photograph: this.#deps.photoFile(model) } : undefined
  }

  install(photographs: boolean): PersonToolsState {
    if (this.state.clips !== "Ready") {
      this.#thenPhotographs ||= photographs
      this.#together = this.#thenPhotographs && this.state.photographs !== "Ready"
      this.#clips.install()
    } else if (photographs && !this.#photographs.isDownloading) {
      this.#together = false
      this.#photographs.install()
    }
    return this.state
  }

  async stop(): Promise<void> {
    this.#thenPhotographs = false
    await Promise.all([this.#clips.stop(), this.#photographs.stop()])
  }

  async remove(): Promise<Result<null>> {
    if (this.#deps.isNeeded()) return { ok: false, error: IN_USE }
    await this.stop()
    const photos = await this.#photographs.remove()
    if (!photos.ok) return photos
    const clips = await this.#clips.remove()
    return clips.ok ? { ok: true, value: null } : clips
  }

  async dispose(): Promise<void> {
    this.#thenPhotographs = false
    await Promise.all([this.#clips.dispose(), this.#photographs.dispose()])
  }

  #changed(): void {
    const { clips } = this.state
    if (this.#thenPhotographs && clips !== "Installing") {
      this.#thenPhotographs = false
      if (clips === "Ready") this.#photographs.install()
    }
    this.#deps.changed(this.state)
  }
}
