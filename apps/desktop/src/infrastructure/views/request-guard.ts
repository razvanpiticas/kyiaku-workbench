import { isOrdinaryChange, isSigningIn, maySend, type ProductDescriptor, type SiteRequest } from "@workbench/products"
import type { WebContents } from "electron"

import type { Stopped } from "../../application/page-tools.ts"

/** How long requests still count as the agent's after its last action, even when the member is busy on the page. */
const SETTLE_MS = 2000

const PRESSES = new Set(["mouseDown", "keyDown", "rawKeyDown", "touchStart"])

/** Asks the member about a delete, and says what came of asking. Nothing comes back for any other request. */
export type AskMember = (request: SiteRequest) => Promise<string> | undefined

/**
 * Lets an agent cause only what the product's list of ordinary changes names. The site can't tell the agent from the
 * member, so whoever used the page last answers for its requests.
 */
export class RequestGuard {
  readonly #product: ProductDescriptor
  readonly #contents: WebContents
  readonly #onHeld: (held: boolean) => void
  #watching = false
  #acting = false
  #lastAction: number | undefined
  #memberTookOver = false
  /** True while a page that the agent asked for is on its way. The page before it still belongs to whoever used it. */
  #opening = false
  #stopped: Stopped | undefined
  /** What came of asking for each delete since then, by its request. */
  readonly #asked = new Map<string, Promise<string>>()
  /** Set while a session's agent uses the page. */
  askMember: AskMember | undefined

  /** `onHeld` hears true when a change that may be the member's was stopped, and false once one of the member's went through. */
  constructor(product: ProductDescriptor, contents: WebContents, onHeld: (held: boolean) => void) {
    this.#product = product
    this.#contents = contents
    this.#onHeld = onHeld
  }

  /** Runs one action of an agent on the page. */
  async act<T>(action: () => Promise<T>): Promise<T> {
    this.#handOver()
    this.#acting = true
    try {
      return await action()
    } finally {
      this.#acting = false
      this.#lastAction = Date.now()
    }
  }

  /** The next page is the agent's, because it may save or accept something as soon as it opens. */
  agentOpens(): void {
    this.#watch()
    this.#opening = true
  }

  /** The member loads a page with a button of Workbench, which the page itself never hears of. */
  memberOpens(): void {
    this.#memberTookOver = true
    this.#opening = false
  }

  /** True until the member uses the page that an agent used. */
  get isAgents(): boolean {
    return this.#lastAction !== undefined && !this.#memberTookOver
  }

  /** The request that was stopped since somebody asked, without what it carried. A delete comes before any other. */
  takeStopped(): Stopped | undefined {
    const stopped = this.#stopped
    this.#stopped = undefined
    this.#asked.clear()
    return stopped
  }

  #handOver(): void {
    this.#watch()
    this.#memberTookOver = false
    this.#lastAction = Date.now()
  }

  /** A page that no agent ever touched loads without this detour. */
  #watch(): void {
    if (this.#watching) return
    this.#watching = true
    this.#contents.on("input-event", (_event, { type }) => {
      if (!this.#acting && PRESSES.has(type)) this.#memberTookOver = true
    })
    this.#contents.on("did-navigate", () => {
      if (this.#opening) this.#handOver()
      this.#opening = false
    })
    // The page before it has unsaved changes and stays.
    this.#contents.on("will-prevent-unload", () => { this.#opening = false })
    this.#contents.session.webRequest.onBeforeRequest(({ method, url }, decide) => {
      if (maySend(this.#product, { method, url })) {
        if (this.#memberTookOver && isOrdinaryChange(this.#product, { method, url })) this.#onHeld(false)
        decide({ cancel: false })
        return
      }
      const stop = this.#isAgentsTurn()
      if (stop) this.#stop({ method, url })
      // The agent hears about its own requests. The member has to hear about one that may have been theirs.
      if (!stop || this.#memberTookOver) this.#onHeld(stop)
      decide({ cancel: stop })
    })
  }

  #stop(request: SiteRequest): void {
    // The member who pressed something a moment ago hears about it on the page, and makes the change again.
    const name = nameOf(request)
    // A site may send the same request again when the first one fails.
    if (this.#asked.has(name)) return
    const outcome = this.#memberTookOver ? undefined : this.askMember?.(request)
    if (!outcome) {
      this.#stopped ??= { request: name }
      return
    }
    this.#asked.set(name, outcome)
    // One click can send several deletes. The agent has to hear about the one that the member is asked about too.
    this.#stopped = { request: name, outcome: Promise.all(this.#asked.values()).then(outcomes => outcomes.join("\n")) }
  }

  #isAgentsTurn(): boolean {
    // The product's next view has a guard of its own, but the same session.
    if (this.#contents.isDestroyed()) return false
    // The member has to get back in, also after a page that the agent asked for.
    if (isSigningIn(this.#product, this.#contents.getURL())) return false
    if (this.#acting) return true
    if (this.#lastAction === undefined) return false
    return !this.#memberTookOver || Date.now() < this.#lastAction + SETTLE_MS
  }
}

/** Names a request without its query, which may hold what somebody typed. */
function nameOf({ method, url }: SiteRequest): string {
  const { host, pathname } = new URL(url)
  return `${method} ${host}${pathname}`
}
