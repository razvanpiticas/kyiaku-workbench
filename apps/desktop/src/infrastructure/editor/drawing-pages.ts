import type { WebContents } from "electron"

import { keepAwake } from "../views/site-wakefulness.ts"

/** The pages that draw videos: for an export, and for an agent that looks. They go on drawing while nobody sees them, for as long as somebody needs that. */
export class DrawingPages {
  /** Every open page, and what lets it rest again while it is kept awake. */
  readonly #pages = new Map<WebContents, (() => void) | undefined>()
  #needs = 0

  attach(contents: WebContents): void {
    this.#pages.set(contents, this.#needs > 0 ? keepAwake(contents) : undefined)
    contents.once("destroyed", () => this.#pages.delete(contents))
  }

  /** Keeps the pages awake until the returned function runs. Each one that needs them has its own. */
  need(): () => void {
    this.#needs += 1
    if (this.#needs === 1) for (const contents of this.#pages.keys()) this.#pages.set(contents, keepAwake(contents))
    let isOver = false
    return () => {
      if (isOver) return
      isOver = true
      this.#needs -= 1
      if (this.#needs > 0) return
      for (const [contents, rest] of this.#pages) {
        rest?.()
        this.#pages.set(contents, undefined)
      }
    }
  }
}
