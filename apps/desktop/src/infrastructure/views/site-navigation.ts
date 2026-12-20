import type { SiteConnection } from "./site-connection.ts"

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
