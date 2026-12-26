import type { Answer, LineUp, LinkInput } from "@workbench/contracts"

import type { LocalFiles } from "./local-files.ts"
import type { VideoEngine } from "./video-engine.ts"

interface LineUpsDependencies {
  readonly files: Pick<LocalFiles, "openRecording">
  readonly engine: Pick<VideoEngine, "lineUp">
  /** Something is listened to now, or nothing is any more. */
  readonly changed: () => void
}

const CLOSED = { ok: false, problem: { code: "Closed" } } as const satisfies Answer<never>

/** Finds where the files of cameras stand beside recordings. Nothing of it is kept: the page puts what was found into its project. */
export class LineUps {
  readonly #deps: LineUpsDependencies
  readonly #running = new Map<AbortController, { readonly camera: string, readonly done: Promise<unknown> }>()

  constructor(deps: LineUpsDependencies) {
    this.#deps = deps
  }

  /** Whether a camera's file is lined up now. */
  get isListening(): boolean {
    return this.#running.size > 0
  }

  /** One that is stopped before the place is found answers that it was closed, also while its files are still looked up. */
  async lineUp(asked: LinkInput<"camera.lineUp">): Promise<Answer<LineUp>> {
    const stop = new AbortController()
    const found = this.#find(asked, stop.signal)
    this.#running.set(stop, { camera: asked.camera, done: found.catch(() => undefined) })
    this.#deps.changed()
    try {
      return await found
    } catch (error) {
      if (stop.signal.aborted) return CLOSED
      throw error
    } finally {
      this.#running.delete(stop)
      this.#deps.changed()
    }
  }

  async #find({ recording: recordingId, track, camera: cameraId }: LinkInput<"camera.lineUp">, signal: AbortSignal): Promise<Answer<LineUp>> {
    const { files, engine } = this.#deps
    const [recording, camera] = await Promise.all([files.openRecording(recordingId), files.openRecording(cameraId)])
    if (signal.aborted) return CLOSED
    if (!recording || !camera) return { ok: false, problem: { code: "NotHere" } }

    const tracks = recording.facts.soundTracks.map(({ index }) => index)
    const [heard] = camera.facts.soundTracks
    if (tracks.length === 0 || !heard) return { ok: true, value: { isLinedUp: false } }
    if (!tracks.includes(track)) throw new Error("This recording has no such sound")

    return { ok: true, value: await engine.lineUp({ recording: { path: recording.path, tracks: [track, ...tracks.filter(other => other !== track)] }, camera: { path: camera.path, track: heard.index } }, signal) }
  }

  /** @param camera Only what listens to this file. */
  stop(camera?: string): void {
    for (const [stop, running] of this.#running) if (camera === undefined || running.camera === camera) stop.abort()
  }

  /** Resolves once nothing listens any more. */
  async stopAll(): Promise<void> {
    this.stop()
    await Promise.all([...this.#running.values()].map(({ done }) => done))
  }
}
