import { REVEAL, type Failure, type HostEvent, type Receipt, type Result, type Trace } from "@workbench/contracts"

import type { WriteMeasures } from "./metrics.ts"
import type { Actor, RealmAccess } from "./realm-access.ts"

/** A record of a product, found by its exact address. */
export interface RecordPage {
  readonly product: string
  /** The product's name. */
  readonly label: string
  /** The id the product puts on the record in its pages. */
  readonly entity: string
  readonly webUrl: string
  /** What the member reads when the product doesn't have it. */
  readonly missing: string
}

/** What the product itself says about a record. `webUrl` is the full address it was found under. */
export type RecordStanding = { readonly found: true, readonly webUrl: string, readonly title?: string } | { readonly found: false, readonly denied: boolean }

export interface Records {
  /** Nothing comes back for an address that isn't the own page of a record. */
  find(webUrl: string): RecordPage | undefined
  /** Rejects when the product can't be asked. */
  read(record: RecordPage, signal: AbortSignal): Promise<RecordStanding>
}

/** What the page on screen shows of the followed record. */
export interface Sight {
  /** How many drawn elements carry its id. */
  readonly matches: number
  /** Height of the middle of its visible part. Present only for a single match that nothing covers. */
  readonly middle?: number
}

/** Outlines one record at a time on its product's page. */
export interface RecordMarks {
  /**
   * Scrolls to the record once, outlines it, and reports every change until another record is followed. `onLeft` hears
   * whenever the product's tab holds another page than the record's own, also when it does so from the start.
   */
  follow(record: RecordPage, onSight: (sight: Sight) => void, onLeft: () => void): void
  /** Draws the website's part of the line, or takes it away. */
  join(visible: boolean): void
  clear(): void
}

export interface SavedChange {
  readonly webUrl: string
  readonly title: string
  readonly verb: string
  readonly fields: readonly string[]
  readonly project?: string
}

interface RevealDependencies {
  readonly realms: Pick<RealmAccess, "admits" | "visit" | "seen" | "onScreen" | "interrupted">
  readonly records: Records
  readonly marks: RecordMarks
  readonly measures: WriteMeasures
  readonly publish: (event: Extract<HostEvent, { type: "receipts" | "trace" }>) => void
  readonly failed: (product: string, error: unknown) => void
}

interface Entry {
  /** Under the address that was named last. */
  record: RecordPage
  receipt: Receipt
  /** How often the member had chosen a record when this one was saved. */
  readonly turn: number
}

type Outcome = Pick<Receipt, "reveal" | "note">

/** Older ones leave the console. */
const MAX_RECEIPTS = 100
/** Whether a record exists is only a help, so a slow answer isn't waited for. */
const READ_TIMEOUT_MS = 5000
/** The window needs a moment to make room for a tab that was just selected. */
const APPEAR_MS = 2000
/** The page is there, and the product still has to draw the record. */
const MARK_WAIT_MS = 15_000
/** A page that is still being drawn may hold a record twice for a moment. */
const UNIQUE_MS = 1000
/** The member may look at a page for as long as it takes to load, and no longer. */
const MEMBER_TIMEOUT_MS = 60_000

const DENIED = "Access denied"
const AMBIGUOUS = "No unique match"
const UNMARKED = "The record is open, but it can’t be marked on this page."
const UNSEEN = "The record is open, but the member doesn't see its page now."
const REPLACED = "Another page was opened in its place."
const LATE = "The page didn’t answer in time."

/** Shows the records an agent changed in place, in the order they were saved. It has no way to change one. */
export class RevealChange {
  readonly #deps: RevealDependencies
  /** The session whose agent makes the changes. */
  #run: string | undefined
  #entries: Entry[] = []
  /** The record that was opened last, and how many were opened up to it. */
  #latest: { readonly operationId: string, readonly opening: number } | undefined
  #openings = 0
  /**
   * Where the product last had each record. An address may leave out the project, and the project that the site would
   * look in changes with every page, so only this one leads to the record again.
   */
  readonly #found = new Map<string, string>()
  /** The one record that may be outlined. */
  #current: Entry | undefined
  #running = new AbortController()
  #turn = 0
  #traced = false
  #doubled: NodeJS.Timeout | undefined
  /** Ends the wait for the record on its page. */
  #noticed: (() => void) | undefined

  constructor(deps: RevealDependencies) {
    this.#deps = deps
  }

  get state(): Extract<HostEvent, { type: "receipts" }> {
    return { type: "receipts", receipts: this.#entries.map(({ receipt }) => receipt), ...(this.#latest && { latest: this.#latest }) }
  }

  /** How many changes the console lists. Nothing keeps the list once Workbench closed. */
  get saved(): number {
    return this.#entries.filter(({ receipt }) => receipt.saved !== undefined).length
  }

  /** A new session starts without the records of the last one. Its id is the run that every change counts under. */
  begin(run: string): void {
    this.#running.abort()
    this.#run = run
    this.#entries = []
    this.#latest = undefined
    this.#found.clear()
    this.#letGo()
    this.#announce()
  }

  /** Keeps what a product confirmed, and names it for `showSaved`. */
  save({ webUrl, title, project, verb, fields }: SavedChange): string {
    const record = this.#deps.records.find(webUrl)
    if (!record) throw new Error("A product confirmed a change of a record without an address")
    this.#found.set(keyOf(record), record.webUrl)
    const { receipt: { runId, operationId } } = this.#add(record, { title, saved: { verb, fields: [...fields] }, ...(project !== undefined && { project }) })
    this.#deps.measures.saved({ runId, operationId })
    return operationId
  }

  /** Shows a saved change by itself, unless the member chose what to look at since. */
  async showSaved(operationId: string, signal: AbortSignal): Promise<void> {
    const entry = this.#entry(operationId)
    if (entry?.turn === this.#turn) await this.#reveal(entry, "agent", signal)
  }

  /** Shows the record of an address that the agent names. */
  async showAddress(webUrl: string, signal: AbortSignal): Promise<Result<RecordPage>> {
    const record = this.#deps.records.find(webUrl)
    if (!record) return refusal("denied", "Untrusted address. Only the own page of a Mentat canvas entry, a Fuseki work item or a Benevox video can be shown.")
    const entry = this.#entries.findLast(entry => keyOf(entry.record) === keyOf(record)) ?? this.#add(record, { title: record.entity })
    entry.record = record
    const { reveal, note } = await this.#reveal(entry, "agent", signal)
    switch (reveal) {
      case REVEAL.shown: return { ok: true, value: record }
      case REVEAL.denied: return refusal("denied", DENIED)
      case undefined: return refusal("stale", note ?? REPLACED)
      default: return refusal("invalid", note ?? UNMARKED)
    }
  }

  /** The member chose one of the records. */
  async choose(operationId: string): Promise<void> {
    const entry = this.#entry(operationId)
    if (!entry) return
    this.#turn += 1
    await this.#reveal(entry, "member", AbortSignal.timeout(MEMBER_TIMEOUT_MS))
  }

  join(visible: boolean): void {
    this.#deps.marks.join(visible)
  }

  #entry(operationId: string): Entry | undefined {
    return this.#entries.find(({ receipt }) => receipt.operationId === operationId)
  }

  #add(record: RecordPage, details: Pick<Receipt, "title" | "saved" | "project">): Entry {
    if (this.#run === undefined) throw new Error("No session is there to keep a record for")
    const { product, label } = record
    const entry = { record, turn: this.#turn, receipt: { runId: this.#run, operationId: crypto.randomUUID(), product, label, ...details } }
    this.#entries = [...this.#entries, entry].slice(-MAX_RECEIPTS)
    this.#announce()
    return entry
  }

  async #reveal(entry: Entry, by: Actor, signal: AbortSignal): Promise<Outcome> {
    this.#running.abort()
    const running = this.#running = new AbortController()
    this.#letGo()
    this.#current = entry
    this.#openings += 1
    this.#latest = { operationId: entry.receipt.operationId, opening: this.#openings }
    this.#set(entry, { reveal: REVEAL.opening })
    const outcome = await this.#open(entry, by, AbortSignal.any([signal, running.signal])).catch((error: unknown): Outcome => {
      if (running.signal.aborted) return { note: REPLACED }
      if (isTimeout(signal)) return { reveal: REVEAL.failed, note: LATE }
      // The session ended, or the agent took its call back. The record stays one press away.
      if (signal.aborted) return {}
      throw error
    })
    // The same record may be on its way again.
    if (running.signal.aborted && this.#current === entry) return outcome
    // An agent hears why nobody sees the record. The member needs no word about it.
    this.#set(entry, outcome.reveal === undefined ? {} : outcome)
    return outcome
  }

  #addressOf({ record }: Entry): string {
    return this.#found.get(keyOf(record)) ?? record.webUrl
  }

  async #open(entry: Entry, by: Actor, limit: AbortSignal): Promise<Outcome> {
    const { record } = entry
    const { realms, marks } = this.#deps
    const { product, label } = record
    if (!realms.admits(product)) return { reveal: REVEAL.failed, note: `Sign in to ${label} to see this record.` }
    const standing = await this.#ask(entry, limit)
    if (standing?.found === false && standing.denied) return goneOf(record, standing)
    // The sites don't hear of a change from outside, so the page is loaded again even when it is on screen.
    const visit = await realms.visit(product, this.#addressOf(entry), by, limit)
    if (!visit.ok) return { reveal: REVEAL.failed, note: visit.error.reason }
    const seen = await realms.seen(product, AbortSignal.any([limit, AbortSignal.timeout(APPEAR_MS)])).then(() => true, () => {
      limit.throwIfAborted()
      return false
    })
    if (!seen && realms.interrupted?.id === product) return { reveal: REVEAL.failed, note: `${label} couldn’t load this page.` }
    if (!seen && !realms.admits(product)) return { reveal: REVEAL.failed, note: `Sign in to ${label} to see this record.` }
    if (standing?.found === false) return goneOf(record, standing)
    marks.follow(record, sight => this.#sighted(entry, sight), () => this.#left(entry))
    // Somebody may have opened another page while this one was on its way.
    const gone = this.#settled(entry)
    if (gone) return gone
    // Another screen of Workbench covers the site. The record counts as shown as soon as the member looks at it.
    if (!seen) return { note: UNSEEN }
    await this.#notice(limit)
    // Nothing on the page stands for the record, so it matters again what the product couldn't say before.
    const known = standing ?? (entry.receipt.reveal === REVEAL.opening ? await this.#ask(entry, limit) : undefined)
    const outcome = this.#settled(entry)
    if (outcome) return outcome
    if (!known) return { reveal: REVEAL.unmarked, note: `The page is open, but ${label} didn’t say whether it has this record.` }
    return known.found ? { reveal: REVEAL.unmarked, note: UNMARKED } : goneOf(record, known)
  }

  /** What the record's page brought. Nothing comes back while it is still awaited. */
  #settled({ receipt: { reveal, note } }: Entry): Outcome | undefined {
    return reveal === REVEAL.opening ? undefined : { ...(reveal && { reveal }), ...(note !== undefined && { note }) }
  }

  /** What the product says about the record. Nothing comes back when it doesn't answer. */
  async #ask(entry: Entry, limit: AbortSignal): Promise<RecordStanding | undefined> {
    const { record } = entry
    const standing = await this.#deps.records.read({ ...record, webUrl: this.#addressOf(entry) }, AbortSignal.any([limit, AbortSignal.timeout(READ_TIMEOUT_MS)])).catch((error: unknown) => {
      limit.throwIfAborted()
      this.#deps.failed(record.product, error)
      return undefined
    })
    // Somebody may have asked for another record meanwhile, and only its page may open.
    limit.throwIfAborted()
    if (standing?.found) this.#found.set(keyOf(record), standing.webUrl)
    // A refusal says nothing about where the record is.
    else if (standing?.denied === false) this.#found.delete(keyOf(record))
    if (standing?.found && standing.title !== undefined && !entry.receipt.saved) entry.receipt = { ...entry.receipt, title: standing.title }
    return standing
  }

  /** Resolves when the record was found, or when it is too late to still expect it. */
  #notice(limit: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer)
        limit.removeEventListener("abort", abort)
        this.#noticed = undefined
      }
      const timer = setTimeout(() => {
        end()
        resolve()
      }, MARK_WAIT_MS)
      const abort = () => {
        end()
        reject(limit.reason)
      }
      limit.addEventListener("abort", abort, { once: true })
      this.#noticed = () => {
        end()
        resolve()
      }
    })
  }

  #sighted(entry: Entry, { matches, middle }: Sight): void {
    if (this.#current !== entry) return
    clearTimeout(this.#doubled)
    const { product } = entry.record
    if (matches === 1 && middle !== undefined && this.#deps.realms.onScreen?.id === product) {
      if (entry.receipt.reveal !== REVEAL.shown) this.#outlined(entry)
      this.#trace({ operationId: entry.receipt.operationId, product, middle })
      this.#noticed?.()
      return
    }
    this.#trace(undefined)
    if (matches < 2) return
    this.#doubled = setTimeout(() => {
      this.#set(entry, { reveal: REVEAL.ambiguous, note: AMBIGUOUS })
      this.#noticed?.()
    }, UNIQUE_MS)
  }

  /** The page has drawn the outline around exactly this record, and the member sees it. */
  #outlined(entry: Entry): void {
    this.#set(entry, { reveal: REVEAL.shown })
    const { runId, operationId, saved } = entry.receipt
    if (saved) this.#deps.measures.shown({ runId, operationId })
  }

  #left(entry: Entry): void {
    if (this.#current !== entry || entry.receipt.reveal !== REVEAL.opening) return
    this.#set(entry, { reveal: REVEAL.failed, note: REPLACED })
    this.#noticed?.()
  }

  #letGo(): void {
    clearTimeout(this.#doubled)
    this.#current = undefined
    this.#deps.marks.clear()
    this.#trace(undefined)
  }

  #set(entry: Entry, outcome: Outcome): void {
    const { reveal: _reveal, note: _note, ...rest } = entry.receipt
    entry.receipt = { ...rest, ...outcome }
    this.#announce()
  }

  #trace(trace: Trace | undefined): void {
    if (!trace && !this.#traced) return
    this.#traced = trace !== undefined
    this.#deps.publish({ type: "trace", ...(trace && { trace }) })
  }

  #announce(): void {
    this.#deps.publish(this.state)
  }
}

function goneOf({ missing }: RecordPage, { denied }: Extract<RecordStanding, { found: false }>): Outcome {
  return denied ? { reveal: REVEAL.denied, note: DENIED } : { reveal: REVEAL.missing, note: missing }
}

/** The same for every address of one record. */
function keyOf({ product, entity }: RecordPage): string {
  return `${product}/${entity}`
}

function isTimeout({ aborted, reason }: AbortSignal): boolean {
  return aborted && reason instanceof DOMException && reason.name === "TimeoutError"
}

function refusal(code: Failure["code"], reason: string): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery: "review" } }
}
