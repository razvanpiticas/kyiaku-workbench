import { isChange, isSigningIn, MEMBER_ONLY, memberOnly, type ProductDescriptor } from "@workbench/products"
import type { WebContents } from "electron"

/** How long requests still count as the agent's after its last action, even when the member is busy on the page. */
const SETTLE_MS = 2000
/** A request that takes longer than this no longer holds anybody up. It may be one that never ends. */
const PATIENCE_MS = 3000

const PRESSES = new Set(["mouseDown", "keyDown", "rawKeyDown", "touchStart"])
/** What a page waits for before it shows something new: another document, or data from its services. Pictures, fonts, prefetched pages and the renewal of its sign-in come when they come. */
const AWAITED = new Set(["xhr"])

/**
 * Keeps an agent from the few changes of a site that only the member may make. The site can't tell the agent from the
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
  /** The member pressed something since an agent last asked for a page. One that is on screen already brings no new one. */
  #hasPressed = false
  #isAgentsPage = false
  #stopped: string | undefined
  /** When each request of the page that waits for its answer gives up holding somebody up. */
  readonly #pending = new Map<number, NodeJS.Timeout>()
  readonly #waiting = new Set<() => void>()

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
    this.#hasPressed = false
    this.#isAgentsPage = true
  }

  /** The member loads a page with a button of Workbench, which the page itself never hears of. */
  memberOpens(): void {
    this.#memberTookOver = true
    this.#opening = false
    this.#isAgentsPage = false
  }

  /** The page that was asked for last in Workbench was asked for by an agent. */
  get isAgentsPage(): boolean {
    return this.#isAgentsPage
  }

  /** An agent used the page last, so what is pressed there is its press and not the member's. */
  get isUsedByAgent(): boolean {
    return this.#acting || (this.#lastAction !== undefined && !this.#memberTookOver)
  }

  /** An agent, and not the member, brings the page that comes now: it asked for it, or pressed what leads there. */
  get isMovedByAgent(): boolean {
    return (this.#opening && !this.#hasPressed) || this.isUsedByAgent
  }

  /** What the first request that was stopped since somebody asked would have done, in the words of `MEMBER_ONLY`. */
  takeStopped(): string | undefined {
    const stopped = this.#stopped
    this.#stopped = undefined
    return stopped
  }

  /** True while the page waits for an answer that may change what it shows. */
  get isBusy(): boolean {
    return this.#pending.size > 0
  }

  /** Resolves as soon as the page waits for nothing any more. */
  async idle(signal: AbortSignal): Promise<void> {
    if (!this.isBusy) return
    signal.throwIfAborted()
    const { promise, resolve, reject } = Promise.withResolvers<undefined>()
    const calm = () => resolve(undefined)
    const abort = () => reject(signal.reason)
    this.#waiting.add(calm)
    signal.addEventListener("abort", abort, { once: true })
    try {
      await promise
    } finally {
      this.#waiting.delete(calm)
      signal.removeEventListener("abort", abort)
    }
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
      if (!this.#acting && PRESSES.has(type)) this.#memberTookOver = this.#hasPressed = true
    })
    const opened = () => {
      if (this.#opening) this.#handOver()
      this.#opening = false
    }
    this.#contents.on("did-navigate", opened)
    this.#contents.on("did-navigate-in-page", (_event, _address, isMainFrame) => { if (isMainFrame) opened() })
    // The page before it has unsaved changes and stays.
    this.#contents.on("will-prevent-unload", () => { this.#opening = false })
    this.#contents.once("destroyed", () => { for (const id of [...this.#pending.keys()]) this.#end(id) })
    const { webRequest } = this.#contents.session
    webRequest.onBeforeRequest(({ id, method, url, webContentsId, resourceType }, decide) => {
      const what = memberOnly(this.#product, { method, url })
      const stop = what !== undefined && this.#isAgentsTurn()
      if (stop) this.#stopped ??= MEMBER_ONLY[what]
      // The agent hears about its own requests. The member has to hear about one that may have been theirs, until a change of theirs went through.
      if (stop ? this.#memberTookOver : this.#memberTookOver && isChange(this.#product, { method, url })) this.#onHeld(stop)
      if (!stop && webContentsId === this.#contents.id && this.#isAwaited(url, resourceType)) this.#begin(id)
      decide({ cancel: stop })
    })
    webRequest.onCompleted(({ id }) => this.#end(id))
    webRequest.onErrorOccurred(({ id }) => this.#end(id))
  }

  #isAwaited(url: string, resourceType: string): boolean {
    if (resourceType === "mainFrame") return true
    if (!AWAITED.has(resourceType) || this.#contents.isDestroyed()) return false
    return new URL(url).origin !== new URL(this.#contents.getURL()).origin
  }

  #begin(id: number): void {
    // A redirect goes on under the same number.
    clearTimeout(this.#pending.get(id))
    this.#pending.set(id, setTimeout(() => this.#end(id), PATIENCE_MS))
  }

  #end(id: number): void {
    const timer = this.#pending.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    this.#pending.delete(id)
    if (this.#pending.size === 0) for (const calm of [...this.#waiting]) calm()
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
