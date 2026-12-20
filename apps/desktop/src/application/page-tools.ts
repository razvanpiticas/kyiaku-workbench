import type { MarkStyleName, PageKey, PageTargetInput, Product, Result } from "@workbench/contracts"

import type { ControlProblem, Named, PageDriver, PageDrivers, PageImage, PageMarks, PageText, PageView, Target } from "./page-driver.ts"
import {
  BEHIND, CLOSED, failedAt, KEYBOARD_IN_SECRET, LED_AWAY, noMark, PROBLEM, refusal, SESSION_ENDED, stopped, UNPICTURED, UNTRUSTED, type Refusal,
} from "./page-refusals.ts"
import { UNSAVED_CHANGES, type RealmAccess } from "./realm-access.ts"
import type { RecordPage, SavedChange } from "./reveal-change.ts"

/** The records of one session. */
export interface SessionReveals {
  save(change: SavedChange): string
  showSaved(operationId: string, signal: AbortSignal): Promise<void>
  showAddress(webUrl: string, signal: AbortSignal): Promise<Result<RecordPage>>
}

/** One thing to do on the page. A target is named the way the agent named it. */
export type PageStep =
  | { readonly action: "navigate", readonly webUrl: string }
  | { readonly action: "click", readonly target: PageTargetInput }
  | { readonly action: "type", readonly target: PageTargetInput, readonly text: string, readonly enter?: boolean | undefined }
  | { readonly action: "press", readonly key: PageKey }
  | { readonly action: "scroll", readonly deltaY: number }
  | { readonly action: "mark", readonly target: PageTargetInput, readonly style: MarkStyleName }
  | { readonly action: "unmark", readonly mark?: string | undefined }

interface PageToolsDependencies {
  readonly realms: Pick<RealmAccess, "onScreen" | "interrupted" | "visit" | "settled" | "seen" | "takeStayed">
  readonly drivers: PageDrivers
  readonly marks: PageMarks
  readonly reveals: SessionReveals
  /** The tab of the console that the agent works in. */
  readonly session: string
  /** Whether the member sees the tab of this session. The page belongs to that one. */
  readonly inFront: () => boolean
  /** The product and exact page an agent may open, or nothing for any other address. */
  readonly findPage: (webUrl: string) => { readonly product: string, readonly address: string } | undefined
  readonly log: { failure(error: unknown): void }
}

/** Where the agent is. The product's name is on every answer. */
export interface PagePlace {
  readonly product: string
  readonly address: string
  readonly title: string
  /** Set when the site was kept from finishing something the agent started earlier. */
  readonly stopped?: string
  /** The page still waited for the site when it was read. */
  readonly loading?: true
}
export type PageReport = PagePlace & PageView
export type PageReading = PageReport & PageText
export type PagePicture = PageReport & { readonly image: PageImage }
/** What a row of steps did. Marks that something covers are drawn too, and come back when it goes. */
export type PageOutcome = PagePlace & Partial<PageText> & { readonly marks?: string[], readonly covered?: string[] } | { readonly removed: number }

const MAX_TEXT_BYTES = 64 * 1024
const MAX_HANDLES = 256
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** A page has 30 seconds to appear, and the action itself takes a moment. */
const ACTION_TIMEOUT_MS = 40_000
/** The window needs a moment to make room for a tab that was just selected. */
const APPEAR_MS = 2000
/** Something that isn't there yet may still come while the page waits for the site. */
const FIND_MS = 5000

const HANDLE = /^e(\d+)-(\d+)$/
const RETRIED = new Set<string>(["missing", "hidden", "disabled"])

type Site = { readonly product: Product, readonly driver: PageDriver, readonly document: string }
type Done = Result<{ readonly mark?: string, readonly shown?: boolean, readonly removed?: number }>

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
    return this.#inTurn(signal, limit => this.#reread(limit))
  }

  screenshot(signal: AbortSignal): Promise<Result<PagePicture>> {
    return this.#inTurn(signal, limit => this.#look(limit, async driver => {
      const image = await driver.capture(MAX_IMAGE_BYTES, limit)
      return typeof image === "string" ? UNPICTURED[image] : { ok: true, value: { image } }
    }))
  }

  /** Does the steps one after the other, and stops at the first one that fails. */
  run(steps: readonly PageStep[], read: boolean, signal: AbortSignal): Promise<Result<PageOutcome>> {
    return this.#inTurn<PageOutcome>(signal, async limit => {
      const [marks, covered] = [[] as string[], [] as string[]]
      let removed = 0
      for (const [index, step] of steps.entries()) {
        const done = await this.#step(step, limit)
        if (!done.ok) return steps.length === 1 ? done : failedAt(index + 1, step.action, done)
        const { mark, shown, removed: gone = 0 } = done.value
        if (mark !== undefined) (shown ? marks : covered).push(mark)
        removed += gone
      }
      // Taking marks away needs no page.
      if (steps.every(({ action }) => action === "unmark")) return { ok: true, value: { removed } }
      const after = read ? await this.#reread(limit) : steps.some(({ action }) => action === "scroll") ? await this.#look(limit) : await this.#place(limit)
      if (!after.ok) return after.error.code === "denied" && steps.some(({ action }) => action !== "mark") ? LED_AWAY : after
      return { ok: true, value: { ...after.value, ...(marks.length > 0 && { marks }), ...(covered.length > 0 && { covered }) } }
    })
  }

  /** Outlines the record of an address for the member, and answers what the page shows then. */
  show(webUrl: string, signal: AbortSignal): Promise<Result<PagePlace>> {
    return this.#inTurn(signal, async limit => {
      const shown = await this.#deps.reveals.showAddress(webUrl, limit)
      return shown.ok ? this.#place(limit) : shown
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

  /** The session is over. Whatever still runs answers nothing any more, and its marks go. */
  async close(): Promise<void> {
    this.#ended.abort()
    await this.#last
    await this.#deps.marks.remove(this.#deps.session).catch((error: unknown) => this.#deps.log.failure(error))
    this.#deps.drivers.release()
  }

  async #step(step: PageStep, limit: AbortSignal): Promise<Done> {
    switch (step.action) {
      case "navigate": return this.#navigate(step.webUrl, limit)
      case "click": return this.#act(step.target, limit, (driver, target) => driver.click(target, limit))
      case "type": return this.#act(step.target, limit, async (driver, target) => {
        const typed = await driver.type(target, step.text, limit)
        return typed === "done" && step.enter ? this.#press(driver, "Enter", limit) : typed
      })
      case "press": return this.#act(undefined, limit, driver => this.#press(driver, step.key, limit))
      case "scroll": return this.#act(undefined, limit, async driver => {
        await driver.scroll(step.deltaY, limit)
        return "done"
      })
      case "mark": return this.#mark(step.target, step.style, limit)
      case "unmark": {
        if (!this.#deps.inFront()) return BEHIND
        const removed = await this.#deps.marks.remove(this.#deps.session, step.mark)
        return step.mark !== undefined && removed === 0 ? noMark(step.mark) : { ok: true, value: { removed } }
      }
    }
  }

  async #navigate(webUrl: string, limit: AbortSignal): Promise<Done> {
    const { realms, findPage, inFront } = this.#deps
    if (!inFront()) return BEHIND
    const page = findPage(webUrl)
    if (!page) return UNTRUSTED
    const visit = await realms.visit(page.product, page.address, "agent", limit)
    if (!visit.ok) return visit
    // Another screen of Workbench may cover the site. The page stays open behind it, but nobody sees it.
    await realms.seen(page.product, AbortSignal.any([limit, AbortSignal.timeout(APPEAR_MS)])).catch(() => limit.throwIfAborted())
    const site = await this.#open(limit)
    return site.ok ? { ok: true, value: {} } : site
  }

  async #press(driver: PageDriver, key: PageKey, limit: AbortSignal): Promise<ControlProblem | "done" | Refusal> {
    return await driver.press(key, limit) === "secret" ? KEYBOARD_IN_SECRET : "done"
  }

  /** Uses the page, and waits until it went as far as it goes by itself. */
  async #act(
    input: PageTargetInput | undefined, limit: AbortSignal,
    use: (driver: PageDriver, target: Target) => Promise<ControlProblem | "done" | Refusal>,
  ): Promise<Done> {
    const site = await this.#open(limit)
    if (!site.ok) return site
    const { product, driver } = site.value
    const target = input === undefined ? { by: "place" as const, words: "body" } : this.#targetOf(input, site.value)
    if (typeof target === "string") return PROBLEM[target]
    // An earlier try to leave the page, such as the member's own, says nothing about this one.
    this.#deps.realms.takeStayed(product.id)
    const outcome = await this.#retrying(driver, limit, () => use(driver, target))
    if (typeof outcome !== "string") return outcome
    if (outcome !== "done") return PROBLEM[outcome]
    await driver.rest(limit)
    await this.#deps.realms.settled(product.id, limit)
    const what = driver.takeStopped()
    if (what !== undefined) return stopped(what)
    if (this.#deps.realms.takeStayed(product.id)) return { ok: false, error: UNSAVED_CHANGES }
    return { ok: true, value: {} }
  }

  async #mark(input: PageTargetInput, style: MarkStyleName, limit: AbortSignal): Promise<Done> {
    const site = await this.#open(limit)
    if (!site.ok) return site
    const { product, driver } = site.value
    const target = this.#targetOf(input, site.value)
    if (typeof target === "string") return PROBLEM[target]
    const named = await this.#retrying(driver, limit, () => driver.locate(target, limit))
    if (typeof named === "string") return PROBLEM[named]
    const { id, shown } = await this.#deps.marks.add(product.id, this.#deps.session, { named, style }, limit)
    return { ok: true, value: { mark: id, shown } }
  }

  /** Something that isn't there yet may come while the page still waits for the site. */
  async #retrying<T>(driver: PageDriver, limit: AbortSignal, attempt: () => Promise<T>): Promise<T> {
    const until = Date.now() + FIND_MS
    for (let calm = false; ; calm = !(await driver.rest(limit))) {
      const outcome = await attempt()
      if (typeof outcome !== "string" || !RETRIED.has(outcome) || calm || Date.now() > until) return outcome
    }
  }

  #targetOf({ handle, name, text, record, nth }: PageTargetInput, { document }: Site): Target | "stale" {
    if (handle !== undefined) {
      const [, reading, index] = HANDLE.exec(handle) ?? []
      if (Number(reading) !== this.#reading.number || document !== this.#reading.document) return "stale"
      return { reading: Number(reading), index: Number(index) }
    }
    const [by, words] = name !== undefined ? ["name", name] as const : text !== undefined ? ["text", text] as const : ["record", record ?? ""] as const
    return { by, words, ...(nth !== undefined && { nth }) } satisfies Named
  }

  /** Reads the page once it waits for nothing any more, or has waited long enough. */
  #reread(limit: AbortSignal): Promise<Result<PageReading>> {
    return this.#look(limit, async (driver, document) => {
      if (driver.isBusy) await driver.rest(limit)
      this.#reading = { number: this.#deps.drivers.nextReading(), document }
      const value = await driver.read(this.#reading.number, { bytes: MAX_TEXT_BYTES, handles: MAX_HANDLES }, limit)
      return { ok: true, value: { ...value, ...(driver.isBusy && { loading: true as const }) } }
    })
  }

  /** Where the agent is, in short. */
  async #place(limit: AbortSignal): Promise<Result<PagePlace>> {
    const look = await this.#look(limit)
    if (!look.ok) return look
    const { width: _width, height: _height, scrollTop: _top, scrollHeight: _scrollHeight, ...place } = look.value
    return { ok: true, value: place }
  }

  /** Collects something about the page, and gives it out only if the member still sees the same page afterwards. */
  async #look<T extends object = object>(
    limit: AbortSignal, collect?: (driver: PageDriver, document: string) => Promise<Result<T>>,
  ): Promise<Result<PageReport & T>> {
    const site = await this.#open(limit)
    if (!site.ok) return site
    const { product, driver, document } = site.value
    const what = driver.takeStopped()
    const collected = collect ? await collect(driver, document) : { ok: true as const, value: {} as T }
    if (!collected.ok) return collected
    const view = await driver.view(limit)
    const now = await this.#open(limit)
    if (!now.ok) return now
    if (now.value.product.id !== product.id || now.value.document !== document) return PROBLEM.stale
    return { ok: true, value: { product: product.label, ...view, ...(what !== undefined && { stopped: stopped(what).error.reason }), ...collected.value } }
  }

  /** The page the member sees at this moment. */
  async #open(limit: AbortSignal): Promise<Result<Site>> {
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
    if (document === undefined || this.#deps.realms.onScreen?.id !== product.id) return CLOSED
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
