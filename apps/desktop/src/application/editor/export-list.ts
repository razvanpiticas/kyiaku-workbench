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
  async cancelUnfinished(): Promise<void> {
    if (!this.videos.some(isActive)) return
    this.#all = this.#all.map(kept => isActive(kept.video) ? { ...kept, video: { ...kept.video, status: "Cancelled", secondsLeft: null } } : kept)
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
    // By the last one of each size the page finds out what changed since.
    const last = new Map(this.#all.filter(({ video }) => video.projectId === projectId && video.status === "Completed").map(kept => [kept.video.size, kept]))
    const isWorthKeeping = (kept: KeptExport) => last.get(kept.video.size) === kept || isActive(kept.video) || kept.video.status === "Completed" && !kept.video.isReported
    this.#all = [...this.#all.filter(kept => kept.video.projectId !== projectId || isWorthKeeping(kept)), added]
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
