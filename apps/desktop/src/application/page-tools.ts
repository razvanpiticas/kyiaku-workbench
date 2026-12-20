import type { Failure, Product, Result } from "@workbench/contracts"

import { UNSAVED_CHANGES, type RealmAccess } from "./realm-access.ts"
import type { RecordPage, SavedChange } from "./reveal-change.ts"

/** Where the page on screen is. */
export interface PageView {
  readonly address: string
  readonly title: string
  readonly width: number
  readonly height: number
  readonly scrollTop: number
  readonly scrollHeight: number
}

export interface PageText {
  readonly text: string
  /** False when the limits left something out. */
  readonly complete: boolean
}

export interface PageImage {
  readonly mimeType: string
  /** Base64. */
  readonly data: string
}

/** Why no picture was taken. Unknown means that the page embeds something nobody can look into. */
export type PictureProblem = "secret" | "unknown" | "tooLarge"

/** Why a control couldn't be used. */
export type ControlProblem = "stale" | "hidden" | "disabled" | "unsupported"

/** The page of one product, as the host can use it. */
export interface PageDriver {
  /** Names the document and its place in the site. Nothing comes back for a page that isn't the product's own content. */
  document(signal: AbortSignal): Promise<string | undefined>
  view(signal: AbortSignal): Promise<PageView>
  /** Numbers the controls it finds. Only the latest reading's controls can be used. */
  read(reading: number, limits: { readonly bytes: number, readonly handles: number }, signal: AbortSignal): Promise<PageText>
  capture(maxBytes: number, signal: AbortSignal): Promise<PageImage | PictureProblem>
  click(reading: number, index: number, signal: AbortSignal): Promise<ControlProblem | "done">
  type(reading: number, index: number, text: string, signal: AbortSignal): Promise<ControlProblem | "done">
  scroll(deltaY: number, signal: AbortSignal): Promise<void>
  /** The request of the site that was stopped since somebody asked, because only the member may cause it. Names nothing it carried. */
  takeStopped(): string | undefined
}

export interface PageDrivers {
  open(product: string): PageDriver
  /** Numbers the next reading. The sessions share the pages, so no two readings of them have the same number. */
  nextReading(): number
  /** Lets go of every page. */
  release(): void
}

/** The records of one session. */
export interface SessionReveals {
  save(change: SavedChange): string
  showSaved(operationId: string, signal: AbortSignal): Promise<void>
  showAddress(webUrl: string, signal: AbortSignal): Promise<Result<RecordPage>>
}

interface PageToolsDependencies {
  readonly realms: Pick<RealmAccess, "onScreen" | "interrupted" | "visit" | "settled" | "seen" | "takeStayed">
  readonly drivers: PageDrivers
  readonly reveals: SessionReveals
  /** Whether the member sees the tab of this session. The page belongs to that one. */
  readonly inFront: () => boolean
  /** The product and exact page an agent may open, or nothing for any other address. */
  readonly findPage: (webUrl: string) => { readonly product: string, readonly address: string } | undefined
  readonly log: { failure(error: unknown): void }
}

/** What an agent learns about the page. The product's name is on every answer. */
export interface PageReport extends PageView {
  readonly product: string
  /** Set when the site was kept from finishing something the agent started earlier. */
  readonly stopped?: string
}

export type PageReading = PageReport & PageText
export type PagePicture = PageReport & { readonly image: PageImage }

const MAX_TEXT_BYTES = 64 * 1024
const MAX_HANDLES = 256
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** A page has 30 seconds to appear, and the action itself takes a moment. */
const ACTION_TIMEOUT_MS = 40_000
/** Gives the page time to react before anybody looks at it again. */
const REACTION_MS = 300
/** The window needs a moment to make room for a tab that was just selected. */
const APPEAR_MS = 2000

const HANDLE = /^e(\d+)-(\d+)$/

const PROBLEM: Readonly<Record<ControlProblem, Failure>> = {
  stale: { code: "stale", reason: "The page changed since it was read. Read it again.", recovery: "review" },
  hidden: { code: "invalid", reason: "Something on the page covers this control. Read the page again.", recovery: "review" },
  disabled: { code: "invalid", reason: "This control is switched off on the page.", recovery: "review" },
  unsupported: { code: "unsupported", reason: "Nothing can be typed into this control.", recovery: "review" },
}
const UNPICTURED: Readonly<Record<PictureProblem, Failure>> = {
  secret: { code: "denied", reason: "A field for a password, code or card is on screen. No picture was taken.", recovery: "review" },
  unknown: { code: "denied", reason: "The page embeds something that Workbench can't check for secrets. No picture was taken. Read the page instead.", recovery: "review" },
  tooLarge: { code: "invalid", reason: "The picture is larger than 4 MB. Read the page instead.", recovery: "review" },
}
/** Another session may use the page now, and whatever this one did there would move what the member sees. */
const BEHIND = refusal("denied", "The member is looking at another tab of the console, so this session can't use the page. The products' own tools work as before. Ask the member to come back to this tab when you need the page.", "review")
const SESSION_ENDED = refusal("denied", "This session ended.", "review")

/**
 * Lets one session's agent use the page the member sees, and nothing else. Every answer is checked against that page a
 * second time after it was collected, because the member can change the tab or the account at any moment.
 */
export class PageTools {
  readonly #deps: PageToolsDependencies
  readonly #ended = new AbortController()
  /** The latest reading, and the document its handles belong to. */
  #reading = { number: 0, document: "" }
  #last: Promise<unknown> = Promise.resolve()

  constructor(deps: PageToolsDependencies) {
    this.#deps = deps
  }

  currentView(signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#inTurn(signal, limit => this.#look(limit))
  }

  read(signal: AbortSignal): Promise<Result<PageReading>> {
    return this.#inTurn(signal, limit => this.#look(limit, async (driver, document) => {
      this.#reading = { number: this.#deps.drivers.nextReading(), document }
      const value = await driver.read(this.#reading.number, { bytes: MAX_TEXT_BYTES, handles: MAX_HANDLES }, limit)
      return { ok: true, value }
    }))
  }

  screenshot(signal: AbortSignal): Promise<Result<PagePicture>> {
    return this.#inTurn(signal, limit => this.#look(limit, async driver => {
      const image = await driver.capture(MAX_IMAGE_BYTES, limit)
      return typeof image === "string" ? { ok: false, error: UNPICTURED[image] } : { ok: true, value: { image } }
    }))
  }

  navigate(webUrl: string, signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#inTurn(signal, async limit => {
      const { realms, findPage, inFront } = this.#deps
      if (!inFront()) return BEHIND
      const page = findPage(webUrl)
      if (!page) return refusal("denied", "Untrusted address. Only pages of the product sites open here.", "review")
      const visit = await realms.visit(page.product, page.address, "agent", limit)
      if (!visit.ok) return visit
      // Another screen of Workbench may cover the site. The page stays open behind it, but nobody sees it.
      await realms.seen(page.product, AbortSignal.any([limit, AbortSignal.timeout(APPEAR_MS)])).catch(() => limit.throwIfAborted())
      return this.#look(limit)
    })
  }

  click(handle: string, signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#act(handle, signal, (driver, control, limit) => driver.click(...control, limit))
  }

  type(handle: string, text: string, signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#act(handle, signal, (driver, control, limit) => driver.type(...control, text, limit))
  }

  scroll(deltaY: number, signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#inTurn(signal, async limit => {
      const site = await this.#open(limit)
      if (!site.ok) return site
      await site.value.driver.scroll(deltaY, limit)
      await pause(REACTION_MS, limit)
      return this.#look(limit)
    })
  }

  /** Outlines the record of an address for the member, and answers what the page shows then. */
  show(webUrl: string, signal: AbortSignal): Promise<Result<PageReport>> {
    return this.#inTurn(signal, async limit => {
      const shown = await this.#deps.reveals.showAddress(webUrl, limit)
      return shown.ok ? this.#look(limit) : shown
    })
  }

  /** Puts a confirmed change into the console at once. Its record opens after everything that was asked for before it. */
  saved(change: SavedChange): void {
    if (this.#ended.signal.aborted) return
    const operationId = this.#deps.reveals.save(change)
    void this.#inTurn(this.#ended.signal, async limit => {
      await this.#deps.reveals.showSaved(operationId, limit)
      return { ok: true, value: undefined }
    })
  }

  /** The session is over. Whatever still runs answers nothing any more. */
  async close(): Promise<void> {
    this.#ended.abort()
    await this.#last
    this.#deps.drivers.release()
  }

  #act(
    handle: string, signal: AbortSignal,
    use: (driver: PageDriver, control: readonly [number, number], limit: AbortSignal) => Promise<ControlProblem | "done">,
  ): Promise<Result<PageReport>> {
    return this.#inTurn(signal, async limit => {
      const site = await this.#open(limit)
      if (!site.ok) return site
      const { product, driver, document } = site.value
      const [, reading, index] = HANDLE.exec(handle) ?? []
      if (Number(reading) !== this.#reading.number || document !== this.#reading.document) return { ok: false, error: PROBLEM.stale }
      // An earlier try to leave the page, such as the member's own, says nothing about this one.
      this.#deps.realms.takeStayed(product.id)
      const outcome = await use(driver, [Number(reading), Number(index)], limit)
      if (outcome !== "done") return { ok: false, error: PROBLEM[outcome] }
      await pause(REACTION_MS, limit)
      await this.#deps.realms.settled(product.id, limit)
      const stopped = driver.takeStopped()
      if (stopped) return refusal("denied", explain(stopped), "review")
      if (this.#deps.realms.takeStayed(product.id)) return { ok: false, error: UNSAVED_CHANGES }
      const after = await this.#look(limit)
      if (after.ok || after.error.code !== "denied") return after
      return refusal("denied", "That was done, but the page it led to isn't open to agents.", "review")
    })
  }

  /** Collects something about the page, and gives it out only if the member still sees the same page afterwards. */
  async #look<T extends object = object>(
    limit: AbortSignal, collect?: (driver: PageDriver, document: string) => Promise<Result<T>>,
  ): Promise<Result<PageReport & T>> {
    const site = await this.#open(limit)
    if (!site.ok) return site
    const { product, driver, document } = site.value
    const stopped = driver.takeStopped()
    const collected = collect ? await collect(driver, document) : { ok: true as const, value: {} as T }
    if (!collected.ok) return collected
    const view = await driver.view(limit)
    const now = await this.#open(limit)
    if (!now.ok) return now
    if (now.value.product.id !== product.id || now.value.document !== document) return { ok: false, error: PROBLEM.stale }
    return { ok: true, value: { product: product.label, ...view, ...(stopped && { stopped: explain(stopped) }), ...collected.value } }
  }

  /** The page the member sees at this moment. */
  async #open(limit: AbortSignal): Promise<Result<{ product: Product, driver: PageDriver, document: string }>> {
    limit.throwIfAborted()
    if (!this.#deps.inFront()) return BEHIND
    const product = this.#deps.realms.onScreen
    if (!product) {
      const interrupted = this.#deps.realms.interrupted
      if (interrupted) return refusal("offline", `${interrupted.label} couldn't load this page. Open another one, or ask the member to reload it.`, "retry")
      return refusal("denied", "No product page is on screen. The member has to be signed in to the product and have its tab open.", "signIn")
    }
    const driver = this.#deps.drivers.open(product.id)
    const document = await driver.document(limit)
    if (document === undefined || this.#deps.realms.onScreen?.id !== product.id) {
      return refusal("denied", "The page on screen isn't open to agents.", "review")
    }
    return { ok: true, value: { product, driver, document } }
  }

  /** One action at a time, in the order they were asked for. */
  #inTurn<T>(signal: AbortSignal, work: (limit: AbortSignal) => Promise<Result<T>>): Promise<Result<T>> {
    const turn = this.#last.then(async (): Promise<Result<T>> => {
      const deadline = AbortSignal.timeout(ACTION_TIMEOUT_MS)
      try {
        const result = await work(AbortSignal.any([signal, this.#ended.signal, deadline]))
        // The session may have ended while the page was read. Nothing of it may leave then.
        return this.#ended.signal.aborted ? SESSION_ENDED : result
      } catch (error) {
        if (this.#ended.signal.aborted) return SESSION_ENDED
        if (signal.aborted) return refusal("cancelled", "Cancelled", "retry")
        if (deadline.aborted) return refusal("timeout", "The page didn't answer in time.", "retry")
        this.#deps.log.failure(error)
        return refusal("uncertain", "The page couldn't be used. It may be changing. Read it again.", "retry")
      }
    })
    this.#last = turn
    return turn
  }
}

function explain(request: string): string {
  return `Workbench stopped this request of the site: ${request}. The member has to do that. An agent can't.`
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, milliseconds)
    signal.addEventListener("abort", abort, { once: true })
  })
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
