import { MESSAGE_LIMITS, REVEAL, type ConsoleList, type Failure, type HostEvent, type LatestOpening, type ListInput, type Receipt, type Result, type Trace } from "@workbench/contracts"

import type { WriteMeasures } from "./metrics.ts"
import type { SessionReveals } from "./page-tools.ts"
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
  /** False when the address leaves out something that the product needs to find the record, such as its project. */
  readonly isFull: boolean
  /** What members call the record, when that is the id in its address. */
  readonly code?: string
}

/** What the product itself says about a record. `webUrl` is the full address it was found under. */
export type RecordStanding = { readonly found: true, readonly webUrl: string, readonly title?: string, readonly code?: string } | { readonly found: false, readonly denied: boolean }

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

/** The lists of one session's console. */
export interface SessionLists {
  /** Puts a list of records into the console, where a press on a row shows its record. */
  list(list: ListInput): Result<{ readonly rows: number }>
}

export interface SavedChange {
  readonly webUrl: string
  readonly title: string
  /** What the product calls the record, when its address doesn't say. */
  readonly code?: string
  readonly verb: string
  readonly fields: readonly string[]
  readonly project?: string
  /** Set for a change whose page opens only when the member presses it. */
  readonly isQuiet?: true
}

interface RevealDependencies {
  readonly realms: Pick<RealmAccess, "admits" | "visit" | "seen" | "onScreen" | "interrupted">
  readonly records: Records
  readonly marks: RecordMarks
  readonly measures: WriteMeasures
  /** Whether the member sees this tab of the console. Only its agent moves what they see on the sites. */
  readonly inFront: (session: string) => boolean
  /** The next place among the messages of the console. */
  readonly order: () => number
  readonly publish: (event: Extract<HostEvent, { type: "receipts" | "trace" }>) => void
  readonly failed: (product: string, error: unknown) => void
}

interface Entry {
  readonly shelf: Shelf
  /** Under the address that was named last. */
  record: RecordPage
  receipt: Receipt
  /** How often the member had chosen a record when this one was saved. */
  readonly turn: number
  /** It never opens by itself, so whether the member saw it in place isn't counted either. */
  readonly isQuiet: boolean
}

/** What the console lists for the agent of one tab. */
interface Shelf {
  readonly session: string
  readonly run: string
  entries: Entry[]
  /** The lists of the agent. Their rows are entries too. */
  lists: ConsoleList[]
  /** The record that was opened last, and how many were opened up to it. */
  latest: LatestOpening | undefined
  /**
   * Where the product last had each record. An address may leave out the project, and the project that the site would
   * look in changes with every page, so only this one leads to the record again.
   */
  readonly found: Map<string, string>
}

type Outcome = Pick<Receipt, "reveal" | "note">

/** Older ones leave the console. Rows of a list stay as long as their list. */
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
const BEHIND = "The member is looking at another tab of the console. The record waits in the list of this tab, one press away."
const LATE = "The page didn’t answer in time."

/**
 * Shows the records that the agents changed, showed or listed in place, in the order they were saved. It has no way to
 * change one. Every tab of the console has records of its own, and the sites show one record at a time.
 */
export class RevealChange {
  readonly #deps: RevealDependencies
  /** By the tab of the console. */
  readonly #shelves = new Map<string, Shelf>()
  #openings = 0
  /** The one record that may be outlined. */
  #current: Entry | undefined
  #running = new AbortController()
  #turn = 0
  #traced = false
  #doubled: NodeJS.Timeout | undefined
  /** Ends the wait for the record on its page. */
  #noticed: (() => void) | undefined
  /** What the page showed of the current record last. */
  #sight: Sight = { matches: 0 }

  constructor(deps: RevealDependencies) {
    this.#deps = deps
  }

  get state(): Extract<HostEvent, { type: "receipts" }>[] {
    return [...this.#shelves.values()].map(stateOf)
  }

  /** How many changes the console lists. Nothing keeps the lists once Workbench closed. */
  get saved(): number {
    return [...this.#shelves.values()].flatMap(({ entries }) => entries).filter(({ receipt }) => receipt.saved !== undefined).length
  }

  /** Another agent in the same tab starts without the records of the last one. Every change counts under its run. */
  begin(session: string, run: string): void {
    this.end(session)
    const shelf: Shelf = { session, run, entries: [], lists: [], latest: undefined, found: new Map() }
    this.#shelves.set(session, shelf)
    this.#announce(shelf)
  }

  /** The tab is gone, and nothing leads to its records any more. */
  end(session: string): void {
    const shelf = this.#shelves.get(session)
    if (!shelf) return
    this.#shelves.delete(session)
    if (this.#current?.shelf !== shelf) return
    this.#running.abort()
    this.#letGo()
  }

  /** The records of one tab, for the tools of its agent. */
  of(session: string): SessionReveals & SessionLists {
    return {
      save: change => this.#save(session, change),
      showSaved: (operationId, signal) => this.#showSaved(operationId, signal),
      showAddress: (webUrl, signal) => this.#showAddress(session, webUrl, signal),
      list: list => this.#list(session, list),
    }
  }

  /** Puts a list of records into the console. Every row has to be the own page of a record, or nothing is listed. */
  #list(session: string, { title, summary, rows }: ListInput): Result<{ readonly rows: number }> {
    const records = rows.map(row => this.#deps.records.find(row.webUrl))
    const wrong = records.findIndex(record => !record)
    if (wrong !== -1) return refusal("invalid", `Row ${wrong + 1} is no record's own page. Only a Mentat canvas entry, a Fuseki work item or a Benevox video can be listed.`)
    const shelf = this.#shelf(session)
    const list: ConsoleList = { id: crypto.randomUUID(), at: this.#deps.order(), title, ...(summary !== undefined && { summary }) }
    shelf.lists = [...shelf.lists, list].slice(-MESSAGE_LIMITS.kept)
    const added = rows.flatMap(({ title, code, state }, index) => {
      const record = records[index]
      return record ? [this.#entryOf(shelf, record, { title, list: list.id, ...(code !== undefined && { code }), ...(state !== undefined && { state }) })] : []
    })
    this.#keep(shelf, added)
    return { ok: true, value: { rows: added.length } }
  }

  /** Keeps what a product confirmed, and names it for `showSaved`. */
  #save(session: string, { webUrl, title, code, project, verb, fields, isQuiet }: SavedChange): string {
    const record = this.#deps.records.find(webUrl)
    if (!record) throw new Error("A product confirmed a change of a record without an address")
    const shelf = this.#shelf(session)
    shelf.found.set(keyOf(record), record.webUrl)
    const { receipt: { runId, operationId } } = this.#add(shelf, record, { title, saved: { verb, fields: [...fields] }, ...(code !== undefined && { code }), ...(project !== undefined && { project }) }, isQuiet === true)
    if (!isQuiet) this.#deps.measures.saved({ runId, operationId })
    return operationId
  }

  /** Shows a saved change by itself, unless it is a quiet one, or the member looks at another tab or chose what to look at since. */
  async #showSaved(operationId: string, signal: AbortSignal): Promise<void> {
    const entry = this.#entry(operationId)
    if (entry?.turn === this.#turn && !entry.isQuiet && this.#deps.inFront(entry.shelf.session)) await this.#reveal(entry, "agent", signal)
  }

  /** Shows the record of an address that the agent names. */
  async #showAddress(session: string, webUrl: string, signal: AbortSignal): Promise<Result<RecordPage>> {
    const record = this.#deps.records.find(webUrl)
    if (!record) return refusal("denied", "Untrusted address. Only the own page of a Mentat canvas entry, a Fuseki work item or a Benevox video can be shown.")
    const shelf = this.#shelf(session)
    const entry = shelf.entries.findLast(entry => entry.receipt.list === undefined && keyOf(entry.record) === keyOf(record)) ?? this.#add(shelf, record, { title: record.entity })
    entry.record = record
    if (!this.#deps.inFront(session)) return refusal("stale", BEHIND)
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
    return [...this.#shelves.values()].flatMap(({ entries }) => entries).find(({ receipt }) => receipt.operationId === operationId)
  }

  #shelf(session: string): Shelf {
    const shelf = this.#shelves.get(session)
    if (!shelf) throw new Error("No agent is there to keep a record for")
    return shelf
  }

  #add(shelf: Shelf, record: RecordPage, details: Pick<Receipt, "title" | "saved" | "project" | "code">, isQuiet = false): Entry {
    const entry = this.#entryOf(shelf, record, details, isQuiet)
    this.#keep(shelf, [entry])
    return entry
  }

  #entryOf(shelf: Shelf, record: RecordPage, details: Pick<Receipt, "title" | "saved" | "project" | "list" | "code" | "state">, isQuiet = false): Entry {
    const { product, label, code } = record
    const receipt = { runId: shelf.run, operationId: crypto.randomUUID(), at: this.#deps.order(), product, label, ...(code !== undefined && { code }), ...details }
    return { shelf, record, turn: this.#turn, isQuiet, receipt }
  }

  /** Adds entries, and lets the oldest records and the rows of lists that are gone leave the console. */
  #keep(shelf: Shelf, added: readonly Entry[]): void {
    const entries = [...shelf.entries, ...added]
    const own = entries.filter(({ receipt }) => receipt.list === undefined).slice(-MAX_RECEIPTS)
    const lists = new Set(shelf.lists.map(({ id }) => id))
    shelf.entries = entries.filter(entry => entry.receipt.list === undefined ? own.includes(entry) : lists.has(entry.receipt.list))
    this.#announce(shelf)
  }

  async #reveal(entry: Entry, by: Actor, signal: AbortSignal): Promise<Outcome> {
    // The member sees it outlined already, and the page needs nothing new.
    const isOutlined = this.#current !== undefined && keyOf(this.#current.record) === keyOf(entry.record) && this.#sight.matches === 1 && this.#sight.middle !== undefined
    this.#running.abort()
    const running = this.#running = new AbortController()
    this.#letGo()
    this.#current = entry
    this.#openings += 1
    entry.shelf.latest = { operationId: entry.receipt.operationId, opening: this.#openings }
    this.#set(entry, { reveal: REVEAL.opening })
    const outcome = await this.#open(entry, by, isOutlined, AbortSignal.any([signal, running.signal])).catch((error: unknown): Outcome => {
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

  #addressOf({ shelf, record }: Entry): string {
    return shelf.found.get(keyOf(record)) ?? record.webUrl
  }

  async #open(entry: Entry, by: Actor, isOutlined: boolean, limit: AbortSignal): Promise<Outcome> {
    const { record, shelf } = entry
    const { realms, marks } = this.#deps
    const { product, label } = record
    if (!realms.admits(product)) return { reveal: REVEAL.failed, note: `Sign in to ${label} to see this record.` }
    const asking = this.#ask(entry, limit)
    // Only the product knows where a record is whose address leaves something out. Any other one opens while it is asked.
    const first = record.isFull || shelf.found.has(keyOf(record)) ? undefined : await asking
    if (first?.found === false && first.denied) return goneOf(record, first)
    void asking.then(standing => { if (standing?.found === false) this.#gone(entry, standing) }, () => undefined)
    // The sites don't hear of a change from outside, so a page that may be older than one loads again.
    const visit = await realms.visit(product, this.#addressOf(entry), by, limit, isOutlined)
    if (!visit.ok) return { reveal: REVEAL.failed, note: visit.error.reason }
    const seen = await realms.seen(product, AbortSignal.any([limit, AbortSignal.timeout(APPEAR_MS)])).then(() => true, () => {
      limit.throwIfAborted()
      return false
    })
    if (!seen && realms.interrupted?.id === product) return { reveal: REVEAL.failed, note: `${label} couldn’t load this page.` }
    if (!seen && !realms.admits(product)) return { reveal: REVEAL.failed, note: `Sign in to ${label} to see this record.` }
    if (first?.found === false) return goneOf(record, first)
    marks.follow(record, sight => this.#sighted(entry, sight), () => this.#left(entry))
    // Somebody may have opened another page while this one was on its way, or the product said that it has no such record.
    const gone = this.#settled(entry)
    if (gone) return gone
    // Another screen of Workbench covers the site. The record counts as shown as soon as the member looks at it.
    if (!seen) return { note: UNSEEN }
    await this.#notice(limit)
    // Nothing on the page stands for the record, so it matters again what the product couldn't say before.
    const said = this.#settled(entry) ? undefined : await asking
    const known = said ?? (entry.receipt.reveal === REVEAL.opening ? await this.#ask(entry, limit) : undefined)
    const outcome = this.#settled(entry)
    if (outcome) return outcome
    if (!known) return { reveal: REVEAL.unmarked, note: `The page is open, but ${label} didn’t say whether it has this record.` }
    return known.found ? { reveal: REVEAL.unmarked, note: UNMARKED } : goneOf(record, known)
  }

  /** The product says that it has no such record, while its page is still awaited. A record that the member sees stays. */
  #gone(entry: Entry, standing: Extract<RecordStanding, { found: false }>): void {
    if (this.#current !== entry || entry.receipt.reveal !== REVEAL.opening) return
    this.#set(entry, goneOf(entry.record, standing))
    this.#noticed?.()
  }

  /** What the record's page brought. Nothing comes back while it is still awaited. */
  #settled({ receipt: { reveal, note } }: Entry): Outcome | undefined {
    return reveal === REVEAL.opening ? undefined : { ...(reveal && { reveal }), ...(note !== undefined && { note }) }
  }

  /** What the product says about the record. Nothing comes back when it doesn't answer. */
  async #ask(entry: Entry, limit: AbortSignal): Promise<RecordStanding | undefined> {
    const { record, shelf: { found } } = entry
    const standing = await this.#deps.records.read({ ...record, webUrl: this.#addressOf(entry) }, AbortSignal.any([limit, AbortSignal.timeout(READ_TIMEOUT_MS)])).catch((error: unknown) => {
      limit.throwIfAborted()
      this.#deps.failed(record.product, error)
      return undefined
    })
    // Somebody may have asked for another record meanwhile, and only its page may open.
    limit.throwIfAborted()
    if (standing?.found) found.set(keyOf(record), standing.webUrl)
    // A refusal says nothing about where the record is.
    else if (standing?.denied === false) found.delete(keyOf(record))
    if (standing?.found) this.#name(entry, standing)
    return standing
  }

  /** The product's own title replaces the agent's, unless the product confirmed a change, and its code fills a gap. */
  #name(entry: Entry, { title, code }: { readonly title?: string, readonly code?: string }): void {
    const { receipt } = entry
    const named = title !== undefined && !receipt.saved && title !== receipt.title
    const coded = code !== undefined && receipt.code === undefined
    if (!named && !coded) return
    entry.receipt = { ...receipt, ...(named && { title }), ...(coded && { code }) }
    this.#announce(entry.shelf)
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

  #sighted(entry: Entry, sight: Sight): void {
    if (this.#current !== entry) return
    this.#sight = sight
    const { matches, middle } = sight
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
    if (saved && !entry.isQuiet) this.#deps.measures.shown({ runId, operationId })
  }

  #left(entry: Entry): void {
    if (this.#current !== entry || entry.receipt.reveal !== REVEAL.opening) return
    this.#set(entry, { reveal: REVEAL.failed, note: REPLACED })
    this.#noticed?.()
  }

  #letGo(): void {
    clearTimeout(this.#doubled)
    this.#current = undefined
    this.#sight = { matches: 0 }
    this.#deps.marks.clear()
    this.#trace(undefined)
  }

  #set(entry: Entry, outcome: Outcome): void {
    const { reveal: _reveal, note: _note, ...rest } = entry.receipt
    entry.receipt = { ...rest, ...outcome }
    this.#announce(entry.shelf)
  }

  #trace(trace: Trace | undefined): void {
    if (!trace && !this.#traced) return
    this.#traced = trace !== undefined
    this.#deps.publish({ type: "trace", ...(trace && { trace }) })
  }

  /** A tab that is gone has no list any more. */
  #announce(shelf: Shelf): void {
    if (this.#shelves.get(shelf.session) === shelf) this.#deps.publish(stateOf(shelf))
  }
}

function stateOf({ session, entries, lists, latest }: Shelf): Extract<HostEvent, { type: "receipts" }> {
  return { type: "receipts", session, receipts: entries.map(({ receipt }) => receipt), lists, ...(latest && { latest }) }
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
