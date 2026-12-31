import type { ExportOrder, VideoExport } from "@workbench/contracts"

type Asked = Pick<ExportOrder, "scenes" | "stretches">
type Weight = { readonly frames: number, readonly ms: number }
type Scene = NonNullable<VideoExport["atScene"]>

/** Scene names and the measured work over the actual stretches to draw. Reused parts add neither time nor a position. */
export class ExportScenes {
  /** The most expensive scene in the original set of stretches still to draw. */
  readonly slowest?: { readonly name: string, readonly msAPicture: number }
  readonly #at = new Map<number, Scene>()
  readonly #toDraw = new Map<number, Weight[]>()
  readonly #left = new Map<number, number>()

  constructor({ scenes = [], stretches }: Asked, draw: readonly number[]) {
    const ordered = scenes.map((scene, index) => ({ ...scene, number: index + 1 })).sort((a, b) => a.fromFrame - b.fromFrame)
    let first = 0
    for (const index of draw) {
      const stretch = stretches[index]
      if (!stretch) continue
      while (first < ordered.length && (ordered[first]?.toFrame ?? 0) <= stretch.fromFrame) first += 1
      const work: Weight[] = []
      for (let n = first; n < ordered.length; n++) {
        const scene = ordered[n]
        if (!scene || scene.fromFrame >= stretch.toFrame) break
        const frames = Math.min(scene.toFrame, stretch.toFrame) - Math.max(scene.fromFrame, stretch.fromFrame)
        if (frames < 1) continue
        if (!this.#at.has(index)) this.#at.set(index, { name: scene.name, number: scene.number, of: scenes.length })
        if (scene.msAPicture) {
          if (!this.slowest || this.slowest.msAPicture < scene.msAPicture) this.slowest = { name: scene.name, msAPicture: scene.msAPicture }
          work.push({ frames, ms: scene.msAPicture })
          this.#left.set(scene.msAPicture, (this.#left.get(scene.msAPicture) ?? 0) + frames)
        }
      }
      if (work.length) this.#toDraw.set(index, work)
    }
  }

  at(index: number): Scene | null {
    return this.#at.get(index) ?? null
  }

  drew(index: number): void {
    for (const { frames, ms } of this.#toDraw.get(index) ?? []) {
      const left = (this.#left.get(ms) ?? 0) - frames
      if (left > 0) this.#left.set(ms, left)
      else this.#left.delete(ms)
    }
    this.#toDraw.delete(index)
  }

  extraSeconds(usualSeconds: number): number {
    let extra = 0
    for (const [ms, frames] of this.#left) extra += frames * Math.max(0, ms / 1000 - usualSeconds)
    return extra
  }
}
