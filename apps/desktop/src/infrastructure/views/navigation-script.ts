/**
 * What a site answered to one event of the navigation contract (contracts/navigate.md, version 1). "unsupported": the
 * page doesn't carry `data-kyiaku-navigation="1"`, so nothing was sent.
 */
export type SiteAnswer = "ok" | "refused" | "unanswered" | "unsupported"

export interface NavigationScript {
  /** Asks the site to go to one of its own pages with its own navigation. */
  navigate(id: string, href: string): Promise<SiteAnswer>
  /** Asks the site to fetch again what the page on screen shows. */
  refresh(id: string): Promise<SiteAnswer>
}

/** The attribute and the value with which a site says that it listens for the events. */
export const NAVIGATION_ATTRIBUTE = "data-kyiaku-navigation"
export const NAVIGATION_VERSION = "1"

/**
 * Runs in a world of Workbench's own inside the page and is sent there as text, so it can use nothing from outside. The
 * page's world and this one share the document and its events, but no objects: every `detail` is a JSON string, both
 * ways. The site's answer counts only with the id that was sent, and an answer that doesn't parse is ignored.
 */
export function installNavigationScript(attribute: string, version: string, answerMs: number): void {
  /** Longer details than this are no answer of the contract. */
  const LONGEST = 4096
  const ask = (event: string, answer: string, detail: { readonly id: string, readonly href?: string }) => new Promise<SiteAnswer>(resolve => {
    if (document.documentElement.getAttribute(attribute) !== version) {
      resolve("unsupported")
      return
    }
    const hear = (heard: Event) => {
      const said: unknown = (heard as CustomEvent<unknown>).detail
      if (typeof said !== "string" || said.length > LONGEST) return
      let parsed: unknown
      try {
        parsed = JSON.parse(said)
      } catch {
        return
      }
      if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== detail.id) return
      end((parsed as { ok?: unknown }).ok === true ? "ok" : "refused")
    }
    const end = (result: SiteAnswer) => {
      clearTimeout(timer)
      document.removeEventListener(answer, hear)
      resolve(result)
    }
    const timer = setTimeout(() => end("unanswered"), answerMs)
    document.addEventListener(answer, hear)
    document.dispatchEvent(new CustomEvent(event, { detail: JSON.stringify(detail) }))
  })
  const script: NavigationScript = {
    navigate: (id, href) => ask("kyiaku:navigate", "kyiaku:navigated", { id, href }),
    refresh: id => ask("kyiaku:refresh", "kyiaku:refreshed", { id }),
  }
  Object.assign(globalThis, { workbenchNavigation: script })
}
