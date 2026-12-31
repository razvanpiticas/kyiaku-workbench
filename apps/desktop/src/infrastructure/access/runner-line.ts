import type { Failure } from "@workbench/contracts"
import {
  contactAnswerSchema, endedStartSchema, readOnlySchema, refusalSchema, RUNNER_CONTRACT, runnerContractSchema, runnerListSchema, runnerRoutineSchema, startedSchema,
  type Claim, type Contact, type ContactAnswer, type EndedStart, type EndStart, type ProductDescriptor, type RefusalReason, type RoutineRunnerAddress, type RunnerRoutine, type Started,
} from "@workbench/products"

import type { ProductAnswer } from "../../application/product-answer.ts"
import type { RoutineReading } from "../../application/routine-book.ts"
import type { StartSource } from "../../application/routine-contacts.ts"
import type { RunnerChoice, RunnerSource } from "../../application/routine-lists.ts"
import { SignInUnread, type Pass, type SiteAccess } from "./site-access.ts"

/** A change of something in the product. A request without one only reads. */
export interface ProductChange {
  readonly method: "PUT" | "DELETE" | "POST"
  readonly body?: unknown
}

/** Sends one request to the product as the account of the pass. */
export type AskProduct = (pass: Pass, address: string, signal: AbortSignal, change?: ProductChange) => Promise<Response>

interface RunnerLineDependencies {
  readonly product: ProductDescriptor
  readonly runner: RoutineRunnerAddress
  readonly access: SiteAccess
  readonly ask: AskProduct
  readonly failed: (source: string, error: unknown) => void
}

const TIMEOUT_MS = 15_000
const UNAUTHORIZED = 401
const FORBIDDEN = 403
const MISSING = 404
const CONFLICT = 409

/** Why a request came to nothing, in words for the member. */
class Refused extends Error {
  readonly failure: Failure
  /** The rule of the product that said no, or the account that it doesn't let in. */
  readonly beside: { readonly refusal?: RefusalReason, readonly denied?: Pass["account"] }

  constructor(code: Failure["code"], reason: string, recovery: Failure["recovery"], beside: Refused["beside"] = {}) {
    super(reason)
    this.failure = { code, reason, recovery }
    this.beside = beside
  }
}

/**
 * The line to one product's routines, over its own web interface, as the account that is signed in on its site. A request
 * for one account goes out as that one, also while the site works as another, as long as it keeps both signed in.
 */
export class RunnerLine implements RunnerSource, StartSource {
  readonly id: string
  readonly product: string
  readonly label: string
  readonly routinesPer: string
  readonly adminOnly: boolean
  readonly #deps: RunnerLineDependencies

  constructor(deps: RunnerLineDependencies) {
    this.id = deps.runner.id
    this.product = deps.product.id
    this.label = deps.product.label
    this.routinesPer = deps.product.routinesPer
    this.adminOnly = deps.runner.adminOnly ?? false
    this.#deps = deps
  }

  list(signal: AbortSignal, account?: string): Promise<ProductAnswer<RoutineReading>> {
    return this.#settle(signal, async limit => {
      const { pass, response } = await this.#send("routines", limit, undefined, account)
      if (response.status === MISSING) throw this.#older()
      const answer: unknown = await (await this.#accepted(response, pass)).json()
      if (runnerContractSchema.parse(answer).contract !== RUNNER_CONTRACT) throw this.#older()
      return { account: pass.account, routines: runnerListSchema.parse(answer).routines }
    })
  }

  setRunner(routine: string, choice: RunnerChoice, account: string, signal: AbortSignal): Promise<ProductAnswer<RunnerRoutine>> {
    return this.#change(routine, { method: "PUT", body: choice }, account, signal)
  }

  clearRunner(routine: string, account: string, signal: AbortSignal): Promise<ProductAnswer<RunnerRoutine>> {
    return this.#change(routine, { method: "DELETE" }, account, signal)
  }

  /** Routines run here, so the product's site is in use, also while no window opened its tab. */
  contact(contact: Contact, account: string, signal: AbortSignal): Promise<ProductAnswer<ContactAnswer>> {
    this.#deps.access.open()
    return this.#post("contact", contact, account, signal, async response => contactAnswerSchema.parse(await response.json()))
  }

  claim(routine: string, claim: Claim, account: string, signal: AbortSignal): Promise<ProductAnswer<Started>> {
    return this.#post(`routines/${encodeURIComponent(routine)}/starts`, claim, account, signal, async response => startedSchema.parse(await response.json()))
  }

  begin(start: string, key: string, account: string, signal: AbortSignal): Promise<ProductAnswer<undefined>> {
    return this.#post(`starts/${encodeURIComponent(start)}/begin`, { key }, account, signal, () => Promise.resolve(undefined))
  }

  end(start: string, ending: EndStart, account: string, signal: AbortSignal): Promise<ProductAnswer<EndedStart>> {
    return this.#post(`starts/${encodeURIComponent(start)}/end`, ending, account, signal, async response => endedStartSchema.parse(await response.json()))
  }

  #post<T>(path: string, body: unknown, account: string, signal: AbortSignal, read: (response: Response) => Promise<T>): Promise<ProductAnswer<T>> {
    return this.#settle(signal, async limit => {
      const { pass, response } = await this.#send(path, limit, { method: "POST", body }, account)
      if (response.status === MISSING) throw new Refused("stale", `${this.label} doesn't know this routine any more.`, "retry")
      return read(await this.#accepted(response, pass))
    })
  }

  #change(routine: string, change: ProductChange, account: string, signal: AbortSignal): Promise<ProductAnswer<RunnerRoutine>> {
    return this.#settle(signal, async limit => {
      const { pass, response } = await this.#send(`routines/${encodeURIComponent(routine)}/runner`, limit, change, account)
      if (response.status === MISSING) throw new Refused("stale", "This routine isn't there any more.", "retry")
      if (response.status === FORBIDDEN) throw await this.#forbidden(response, "You need permission to manage this project's routines.")
      return runnerRoutineSchema.parse(await (await this.#accepted(response, pass)).json())
    })
  }

  /** A token that the product doesn't accept any more is renewed once. Nothing happened with the one before. */
  async #send(path: string, signal: AbortSignal, change?: ProductChange, account?: string): Promise<{ pass: Pass, response: Response }> {
    const { access, ask, runner } = this.#deps
    for (let isLast = false; ; isLast = true) {
      const pass = await access.pass(signal, account)
      if (!pass) throw new Refused("invalid", `Sign in to ${this.label} to see its routines.`, "signIn")
      if (account !== undefined && pass.account.id !== account) throw new Refused("stale", `Another account is signed in to ${this.label} now.`, "signIn")
      const response = await ask(pass, `${runner.url}/${path}`, signal, change).catch((error: unknown) => {
        if (signal.aborted) throw error
        throw new Refused("offline", `Connection failed. ${this.label} didn't answer.`, "retry")
      })
      if (response.status !== UNAUTHORIZED) return { pass, response }
      access.refused(pass.accessToken)
      if (isLast) throw new Refused("stale", `${this.label} didn't accept the sign-in of its own tab.`, "retry")
    }
  }

  /** Lets a good answer through. A refusal of the product comes as its own sentence. */
  async #accepted(response: Response, { account }: Pass): Promise<Response> {
    if (response.ok) return response
    if (response.status === FORBIDDEN) throw await this.#forbidden(response, `Access denied. ${this.label} doesn't let this account use its routines.`, { denied: account })
    const refusal = response.status === CONFLICT ? refusalSchema.safeParse(await response.json()) : undefined
    if (refusal?.success) throw new Refused("invalid", refusal.data.detail, "retry", { refusal: refusal.data.reason })
    throw new Error(`${this.id} answered ${response.status} about its routines`)
  }

  /** With a sentence of the product it is about the organisation, whose plan ended. Without one it is about the account. */
  async #forbidden(response: Response, reason: string, beside?: Refused["beside"]): Promise<Refused> {
    const told = readOnlySchema.safeParse(await response.json().catch(() => undefined))
    return told.success ? new Refused("denied", told.data.detail, "review") : new Refused("denied", reason, "review", beside)
  }

  #older(): Refused {
    return new Refused("unsupported", `${this.label}'s server is older than this Workbench, so its routines can't run here yet.`, "review")
  }

  /** Rejects only when whoever asked gave up. */
  async #settle<T>(signal: AbortSignal, work: (limit: AbortSignal) => Promise<T>): Promise<ProductAnswer<T>> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
    try {
      return { ok: true, value: await work(limit) }
    } catch (error) {
      if (error instanceof Refused) return { ok: false, error: error.failure, ...error.beside }
      if (signal.aborted) throw error
      if (limit.aborted) return { ok: false, error: { code: "timeout", reason: `${this.label} didn't answer in time.`, recovery: "retry" } }
      if (error instanceof SignInUnread) return { ok: false, error: { code: "stale", reason: `${this.label} didn't say who is signed in there.`, recovery: "retry" } }
      this.#deps.failed(this.id, error)
      return { ok: false, error: { code: "uncertain", reason: `${this.label} couldn't be asked.`, recovery: "retry" } }
    }
  }
}
