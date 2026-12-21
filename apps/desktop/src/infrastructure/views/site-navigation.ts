import { randomUUID } from "node:crypto"

import { installNavigationScript, NAVIGATION_ATTRIBUTE, NAVIGATION_VERSION, type NavigationScript, type SiteAnswer } from "./navigation-script.ts"
import type { SiteConnection } from "./site-connection.ts"
import { SiteWorld } from "./site-world.ts"

/** Runs in the page's own world, which the site controls, so it gets nothing but the address. */
function leaveFor(path: string): boolean {
  // The sites are built with Next.js, whose router stands there for this. Any other site loads the page anew.
  const router = (window as { next?: { router?: { push?: unknown } } }).next?.router
  if (typeof router?.push !== "function") return false
  // The question the browser asks before it leaves a page. A site with unsaved changes says that it wants to stay.
  const question = document.createEvent("BeforeUnloadEvent")
  question.initEvent("beforeunload", false, true)
  dispatchEvent(question)
  if (question.defaultPrevented || question.returnValue) return false
  ;(router.push as (path: string) => void)(path)
  return true
}

/**
 * Asks the site to show another of its pages without loading a document, as its own links do. False when it can't, or
 * when the page on screen has changes that it would lose.
 */
export async function moveWithin(connection: SiteConnection, user: object, to: URL, signal: AbortSignal): Promise<boolean> {
  try {
    const answer = await connection.send(user, "Runtime.evaluate", { expression: `(${String(leaveFor)})(${JSON.stringify(`${to.pathname}${to.search}`)})`, returnByValue: true }, signal)
    return (answer as { result?: { value?: unknown } }).result?.value === true
  } catch {
    // A page that is going away has no router any more.
    return false
  } finally {
    connection.release(user)
  }
}

/** The site answers every event of the contract within 10 seconds. A little more covers the way there and back. */
const ANSWER_MS = 10_500

/**
 * Sends one event of the sites' navigation contract from a world of Workbench's own, and waits for the site's answer.
 * Nothing of the page's own scripts runs in that world, and the page gets nothing but a JSON string.
 */
export async function askSite(connection: SiteConnection, ask: { readonly navigate: URL } | { readonly refresh: true }, signal: AbortSignal): Promise<SiteAnswer | "failed"> {
  const world = new SiteWorld<NavigationScript>({
    connection, name: "workbenchNavigation", install: installNavigationScript, values: [NAVIGATION_ATTRIBUTE, NAVIGATION_VERSION, ANSWER_MS],
  })
  const limit = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS + 1000)])
  try {
    return "navigate" in ask ? await world.run("navigate", [randomUUID(), ask.navigate.href], limit) : await world.run("refresh", [randomUUID()], limit)
  } catch {
    // The page went away, or its document was replaced.
    return "failed"
  } finally {
    world.release()
  }
}
