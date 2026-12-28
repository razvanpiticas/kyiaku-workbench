import type { WebContents } from "electron"

import { ANY_PAGE, type PageOpen, type WantedPage } from "../../application/editor/page-open.ts"

interface ProductPages {
  /** The address of a project's own page. */
  readonly projectPage: (projectId: string) => string
  /** Whether an address is one of the pages that a signed-in member works on. */
  readonly isPage: (address: URL) => boolean
}

/** Stands for any page of the product among the addresses of those that are open. */
const ANY = "any"

/** Knows from the addresses of the product's views which of its pages are open there, whether the member sees them now or not. */
export class ProjectPages implements PageOpen {
  readonly #product: ProductPages
  readonly #isMovedByAgent: (view: WebContents) => boolean
  readonly #views = new Set<WebContents>()
  readonly #watchers = new Set<() => void>()
  /** When the member left each page that was open here. */
  readonly #left = new Map<string, number>()
  #open: ReadonlySet<string> = new Set()

  /** @param isMovedByAgent Whether an agent, and not the member, leads a view to the page that it shows now. */
  constructor(product: ProductPages, isMovedByAgent: (view: WebContents) => boolean) {
    this.#product = product
    this.#isMovedByAgent = isMovedByAgent
  }

  attach(contents: WebContents): void {
    const moved = () => {
      const before = this.#open
      this.#open = new Set([...this.#views].flatMap(view => this.#openedBy(view.getURL())))
      for (const page of before) {
        if (this.#open.has(page)) continue
        if (this.#isMovedByAgent(contents)) this.#left.delete(page)
        else this.#left.set(page, Date.now())
      }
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

  isOpen(page: WantedPage): boolean {
    return this.#open.has(this.#nameOf(page))
  }

  wasLeftSince(page: WantedPage, sinceMs: number): boolean {
    return (this.#left.get(this.#nameOf(page)) ?? 0) >= sinceMs
  }

  leadsTo(address: string, projectId: string): "Project" | "Product" | "Elsewhere" {
    const project = this.#product.projectPage(projectId)
    if (!URL.canParse(address) || new URL(address).origin !== new URL(project).origin) return "Elsewhere"
    return pageOf(address)?.replace(/\/+$/, "") === project ? "Project" : "Product"
  }

  async opened(page: WantedPage, signal: AbortSignal): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const gaveUp = () => resolve(false)
    const unwatch = this.watch(() => { if (this.isOpen(page)) resolve(true) })
    signal.addEventListener("abort", gaveUp, { once: true })
    if (this.isOpen(page)) resolve(true)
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

  /** What an address that a view shows opens. */
  #openedBy(address: string): string[] {
    const page = pageOf(address)
    if (page === undefined) return []
    return this.#product.isPage(new URL(address)) ? [page, this.#nameOf(ANY_PAGE)] : [page]
  }

  #nameOf(page: WantedPage): string {
    return "projectId" in page ? this.#product.projectPage(page.projectId) : ANY
  }
}

/** The address of a page without what is only shown on it. A view that has shown nothing yet has none. */
function pageOf(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined
  const { origin, pathname } = new URL(address)
  return `${origin}${pathname}`
}
