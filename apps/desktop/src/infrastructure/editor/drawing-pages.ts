import type { WebContents } from "electron"

import { keepAwake } from "../views/site-wakefulness.ts"

/** The pages that draw the exports. They go on drawing while their tab is hidden, for as long as there is something to draw. */
export class DrawingPages {
  /** Every open page, and what lets it rest again while it is kept awake. */
  readonly #pages = new Map<WebContents, (() => void) | undefined>()
  #isDrawing = false

  attach(contents: WebContents): void {
    this.#pages.set(contents, this.#isDrawing ? keepAwake(contents) : undefined)
    contents.once("destroyed", () => this.#pages.delete(contents))
  }

  /** An export began, or the last one ended. */
  draw(isDrawing: boolean): void {
    if (isDrawing === this.#isDrawing) return
    this.#isDrawing = isDrawing
    for (const [contents, rest] of this.#pages) {
      rest?.()
      this.#pages.set(contents, isDrawing ? keepAwake(contents) : undefined)
    }
  }
}
