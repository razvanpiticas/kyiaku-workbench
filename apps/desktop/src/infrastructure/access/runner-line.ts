import type { Failure, Result } from "@workbench/contracts"
import {
  refusalSchema, RUNNER_CONTRACT, runnerContractSchema, runnerListSchema, runnerRoutineSchema,
  type ProductDescriptor, type RoutineRunnerAddress, type RunnerRoutine,
} from "@workbench/products"

import type { RoutineReading, RunnerChoice, RunnerSource } from "../../application/routines.ts"
import { SignInUnread, type Pass, type SiteAccess } from "./site-access.ts"

/** A change of something in the product. A request without one only reads. */
export interface ProductChange {
  readonly method: "PUT" | "DELETE"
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

  constructor(code: Failure["code"], reason: string, recovery: Failure["recovery"]) {
    super(reason)
    this.failure = { code, reason, recovery }
  }
}

/** The line to one product's routines, over its own web interface, as the account that is signed in on its site. */
export class RunnerLine implements RunnerSource {
  readonly id: string
  readonly product: string
  readonly label: string
  readonly #deps: RunnerLineDependencies

  constructor(deps: RunnerLineDependencies) {
    this.id = deps.runner.id
    this.product = deps.product.id
    this.label = deps.product.label
    this.#deps = deps
  }

  list(signal: AbortSignal): Promise<Result<RoutineReading>> {
    return this.#settle(signal, async limit => {
      const { pass, response } = await this.#send("routines", limit)
      if (response.status === MISSING) throw this.#older()
      const answer: unknown = await this.#read(response)
      if (runnerContractSchema.parse(answer).contract !== RUNNER_CONTRACT) throw this.#older()
      return { account: pass.account, routines: runnerListSchema.parse(answer).routines }
    })
  }

  setRunner(routine: string, choice: RunnerChoice, account: string, signal: AbortSignal): Promise<Result<RunnerRoutine>> {
    return this.#change(routine, { method: "PUT", body: choice }, account, signal)
  }

  clearRunner(routine: string, account: string, signal: AbortSignal): Promise<Result<RunnerRoutine>> {
    return this.#change(routine, { method: "DELETE" }, account, signal)
  }

  #change(routine: string, change: ProductChange, account: string, signal: AbortSignal): Promise<Result<RunnerRoutine>> {
    return this.#settle(signal, async limit => {
      const { response } = await this.#send(`routines/${encodeURIComponent(routine)}/runner`, limit, change, account)
      if (response.status === MISSING) throw new Refused("stale", "This routine isn't there any more.", "retry")
      if (response.status === FORBIDDEN) throw new Refused("denied", "You need permission to manage this project's routines.", "review")
      return runnerRoutineSchema.parse(await this.#read(response))
    })
  }

  /** A token that the product doesn't accept any more is renewed once. Nothing happened with the one before. */
  async #send(path: string, signal: AbortSignal, change?: ProductChange, account?: string): Promise<{ pass: Pass, response: Response }> {
    const { access, ask, runner } = this.#deps
    for (let isLast = false; ; isLast = true) {
      const pass = await access.pass(signal)
      if (!pass) throw new Refused("invalid", `Sign in to ${this.label} to see its routines.`, "signIn")
      if (account !== undefined && pass.account.id !== account) throw new Refused("stale", `Another account is signed in to ${this.label} now.`, "retry")
      const response = await ask(pass, `${runner.url}/${path}`, signal, change).catch((error: unknown) => {
        if (signal.aborted) throw error
        throw new Refused("offline", `Connection failed. ${this.label} didn't answer.`, "retry")
      })
      if (response.status !== UNAUTHORIZED) return { pass, response }
      access.refused(pass.accessToken)
      if (isLast) throw new Refused("stale", `${this.label} didn't accept the sign-in of its own tab.`, "retry")
    }
  }

  /** The body of a good answer. A refusal of the product comes as its own sentence. */
  async #read(response: Response): Promise<unknown> {
    if (response.ok) return response.json()
    if (response.status === FORBIDDEN) throw new Refused("denied", `Access denied. ${this.label} doesn't let this account use its routines.`, "review")
    const refusal = response.status === CONFLICT ? refusalSchema.safeParse(await response.json()) : undefined
    if (refusal?.success) throw new Refused("invalid", refusal.data.detail, "retry")
    throw new Error(`${this.id} answered ${response.status} about its routines`)
  }

  #older(): Refused {
    return new Refused("unsupported", `${this.label}'s server is older than this Workbench, so its routines can't run here yet.`, "review")
  }

  /** Rejects only when whoever asked gave up. */
  async #settle<T>(signal: AbortSignal, work: (limit: AbortSignal) => Promise<T>): Promise<Result<T>> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
    try {
      return { ok: true, value: await work(limit) }
    } catch (error) {
      if (error instanceof Refused) return { ok: false, error: error.failure }
      if (signal.aborted) throw error
      if (limit.aborted) return { ok: false, error: { code: "timeout", reason: `${this.label} didn't answer in time.`, recovery: "retry" } }
      if (error instanceof SignInUnread) return { ok: false, error: { code: "stale", reason: `${this.label} didn't say who is signed in there.`, recovery: "retry" } }
      this.#deps.failed(this.id, error)
      return { ok: false, error: { code: "uncertain", reason: `${this.label} couldn't be asked.`, recovery: "retry" } }
    }
  }
}
