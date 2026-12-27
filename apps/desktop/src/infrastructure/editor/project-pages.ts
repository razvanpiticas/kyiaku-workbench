import type { WebContents } from "electron"

import type { ProjectOpen } from "../../application/editor/agent-tabs-ports.ts"

/** Knows from the addresses of the product's views which project is open there, whether the member sees them now or not. */
export class ProjectPages implements ProjectOpen {
  readonly #projectPage: (projectId: string) => string
  readonly #views = new Set<WebContents>()
  readonly #watchers = new Set<() => void>()
  /** When each page was left that was open here. */
  readonly #left = new Map<string, number>()
  #open: ReadonlySet<string> = new Set()

  /** @param projectPage The address of a project's own page. */
  constructor(projectPage: (projectId: string) => string) {
    this.#projectPage = projectPage
  }

  attach(contents: WebContents): void {
    const moved = () => {
      const before = this.#open
      this.#open = new Set([...this.#views].flatMap(view => pageOf(view.getURL()) ?? []))
      for (const page of before) if (!this.#open.has(page)) this.#left.set(page, Date.now())
      for (const watcher of [...this.#watchers]) watcher()
    }
    this.#views.add(contents)
    contents.on("did-navigate", moved)
    contents.on("did-navigate-in-page", (_event, _address, isMainFrame) => { if (isMainFrame) moved() })
    contents.once("destroyed", () => {
      this.#views.delete(contents)
      moved()
    })
  }

  isOpen(projectId: string): boolean {
    return this.#open.has(this.#projectPage(projectId))
  }

  wasOpenSince(projectId: string, sinceMs: number): boolean {
    return this.isOpen(projectId) || (this.#left.get(this.#projectPage(projectId)) ?? 0) >= sinceMs
  }

  async opened(projectId: string, signal: AbortSignal): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const gaveUp = () => resolve(false)
    const unwatch = this.watch(() => { if (this.isOpen(projectId)) resolve(true) })
    signal.addEventListener("abort", gaveUp, { once: true })
    if (this.isOpen(projectId)) resolve(true)
    else if (signal.aborted) gaveUp()
    try {
      return await promise
    } finally {
      unwatch()
      signal.removeEventListener("abort", gaveUp)
    }
  }

  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => { this.#watchers.delete(watcher) }
  }
}

/** The address of a page without what is only shown on it. A view that has shown nothing yet has none. */
function pageOf(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined
  const { origin, pathname } = new URL(address)
  return `${origin}${pathname}`
}
