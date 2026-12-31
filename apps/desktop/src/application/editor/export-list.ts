import type { LinkEvent, VideoExport } from "@workbench/contracts"

import type { ExportStore, KeptExport } from "./export-ports.ts"

interface ExportListDependencies {
  readonly store: Pick<ExportStore, "read" | "write">
  readonly tell: (event: Extract<LinkEvent, { kind: "exports" }>) => void
  /** An export began, or one ended. */
  readonly changed: () => void
  readonly failed: (error: unknown) => void
}

const ACTIVE: ReadonlySet<VideoExport["status"]> = new Set(["Waiting", "Running"])

/** Whether an export waits or is made. */
export const isActive = ({ status }: VideoExport): boolean => ACTIVE.has(status)

/** Every export that somebody may still ask about, the last one last. Each change is told to the page and kept on this computer. */
export class ExportList {
  readonly #deps: ExportListDependencies
  #all: readonly KeptExport[]
  #saving: Promise<void> = Promise.resolve()

  private constructor(deps: ExportListDependencies, all: readonly KeptExport[]) {
    this.#deps = deps
    this.#all = all
  }

  static async open(deps: ExportListDependencies): Promise<ExportList> {
    // A list that can't be read is worth less than a Workbench that starts. The files it names are the founder's and stay.
    return new ExportList(deps, await deps.store.read().catch((error: unknown) => {
      deps.failed(error)
      return []
    }))
  }

  /** Workbench has just started, so nothing is made. Nobody is told: no page is there yet. */
  async stopUnfinished(): Promise<void> {
    if (!this.videos.some(isActive)) return
    this.#all = this.#all.map(kept => isActive(kept.video) ? { ...kept, video: { ...kept.video, status: "Stopped", wasClosed: true, secondsLeft: null } } : kept)
    this.#save()
    await this.#saving
  }

  get all(): readonly KeptExport[] {
    return this.#all
  }

  get videos(): VideoExport[] {
    return this.#all.map(({ video }) => video)
  }

  /** Resolves when every change so far is kept. */
  get saved(): Promise<void> {
    return this.#saving
  }

  has(id: string): boolean {
    return this.#all.some(({ video }) => video.id === id)
  }

  get(id: string): KeptExport {
    const kept = this.#all.find(({ video }) => video.id === id)
    if (!kept) throw new Error(`There is no export ${id}`)
    return kept
  }

  video(id: string): VideoExport {
    return this.get(id).video
  }

  /** Puts a new one at the end. Those of the same project that say nothing any more leave the list. */
  add(added: KeptExport): void {
    const { projectId } = added.video
    // By the last one of each kind and size the page finds out what changed since.
    const format = (video: VideoExport) => [video.kind ?? "Mp4", video.size].join("/")
    const last = new Map(this.#all.filter(({ video }) => video.projectId === projectId && video.status === "Completed").map(kept => [format(kept.video), kept]))
    const isWorthKeeping = (kept: KeptExport) => last.get(format(kept.video)) === kept || isActive(kept.video) || kept.video.status === "Stopped"
      || kept.video.status === "Completed" && !kept.video.isReported || added.video.rows && added.video.rows.group === kept.video.rows?.group
    this.#all = [...this.#all.filter(kept => kept.video.id !== added.order?.goesOn && (kept.video.projectId !== projectId || isWorthKeeping(kept))), added]
    this.#keep()
  }

  /** Lets go of what became of a project that was deleted. What is still made goes on. */
  leave(projectId: string): void {
    this.#all = this.#all.filter(({ video }) => video.projectId !== projectId || isActive(video))
    this.#keep()
  }

  change(id: string, change: Partial<VideoExport>): VideoExport {
    this.#put(id, change)
    this.#keep()
    return this.video(id)
  }

  /** Clearing the parts in Settings can affect several stopped orders at once. */
  partsCleared(keys: ReadonlySet<string>): void {
    let changed = false
    this.#all = this.#all.map(kept => {
      if (kept.video.status !== "Stopped" || kept.video.partsWereCleared || !kept.heldKeys?.some(key => keys.has(key))) return kept
      changed = true
      return { ...kept, video: { ...kept.video, partsWereCleared: true } }
    })
    if (changed) this.#keep()
  }

  rows(group: string, update: (rows: NonNullable<VideoExport["rows"]>) => VideoExport["rows"]): void {
    let changed = false
    this.#all = this.#all.map(kept => {
      if (kept.video.rows?.group !== group) return kept
      changed = true
      return { ...kept, video: { ...kept.video, rows: update(kept.video.rows) } }
    })
    if (changed) this.#keep()
  }

  /** Keep the order and keys only while the export can still be continued. */
  end(id: string, change: Partial<VideoExport>, keys?: readonly string[]): VideoExport {
    const kept = this.get(id)
    const video = { ...kept.video, ...change, secondsLeft: null }
    const next = video.status === "Stopped" ? { ...kept, video, ...keys && { heldKeys: keys } } : { path: kept.path, video }
    this.#all = this.#all.map(one => one === kept ? next : one)
    this.#keep()
    return video
  }

  /** How far one is. That is worth nothing after Workbench was closed, so it isn't kept. */
  progress(id: string, percentDone: number, secondsLeft: number | null): void {
    this.#put(id, { percentDone, secondsLeft })
    this.#tell()
  }

  #put(id: string, change: Partial<VideoExport>): void {
    this.#all = this.#all.map(kept => kept.video.id === id ? { ...kept, video: { ...kept.video, ...change } } : kept)
  }

  #keep(): void {
    this.#save()
    this.#tell()
    this.#deps.changed()
  }

  #save(): void {
    const { store, failed } = this.#deps
    const all = this.#all
    this.#saving = this.#saving.then(() => store.write(all)).catch(failed)
  }

  #tell(): void {
    this.#deps.tell({ kind: "exports", exports: this.videos })
  }
}
