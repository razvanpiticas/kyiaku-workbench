/** The page that an agent needs: the one of a project, or any page of the product, for what no project belongs to. */
export type WantedPage = { readonly projectId: string } | { readonly page: "Any" }
export const ANY_PAGE: WantedPage = { page: "Any" }

export function isSamePage(one: WantedPage, other: WantedPage): boolean {
  return "projectId" in one ? "projectId" in other && one.projectId === other.projectId : "page" in other
}

/** The pages of the product that edits videos which are open in its view, whether the member sees it now or not. */
export interface PageOpen {
  isOpen(page: WantedPage): boolean
  /** Whether the member left it since then, by themselves and for the last time. A page that an agent led away is none that they left. */
  wasLeftSince(page: WantedPage, sinceMs: number): boolean
  /** Where an address leads: to the project's own page, to another page of its product, or elsewhere. */
  leadsTo(address: string, projectId: string): "Project" | "Product" | "Elsewhere"
  /** Resolves true once the page is open, and false when nobody waits any more. */
  opened(page: WantedPage, signal: AbortSignal): Promise<boolean>
  /** Hears whenever the view shows another page, until the returned function runs. */
  watch(watcher: () => void): () => void
}
