import type { Failure } from "@workbench/contracts"
import type { Fetch } from "@workbench/products"

const SERVER_ERROR = 500

/** The requests of one step. It remembers a lost connection, because the libraries report one in many ways. */
export class Link {
  readonly #fetch: Fetch
  #signal: AbortSignal
  #deadline: AbortSignal | undefined
  #lost = false

  constructor(fetch: Fetch, signal: AbortSignal) {
    this.#fetch = fetch
    this.#signal = signal
  }

  get signal(): AbortSignal {
    return this.#signal
  }

  /** Why the step failed, when the time or the connection to this product ran out. */
  failure(label: string): Failure | undefined {
    if (this.#deadline?.aborted) return { code: "timeout", reason: "Check timed out", recovery: "retry" }
    if (this.#lost) return { code: "offline", reason: `Connection failed. ${label} didn't answer.`, recovery: "retry" }
    return undefined
  }

  /** Ends everything that follows after this time. */
  limit(milliseconds: number): void {
    this.#deadline = AbortSignal.timeout(milliseconds)
    this.#signal = AbortSignal.any([this.#signal, this.#deadline])
  }

  readonly fetch: Fetch = async (url, init) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, this.#signal]) : this.#signal
    try {
      const response = await this.#fetch(url, { ...init, signal })
      if (response.status >= SERVER_ERROR) this.#lost = true
      return response
    } catch (error) {
      if (!signal.aborted) this.#lost = true
      throw error
    }
  }
}

/** The product itself refused this account. */
export function accessDenied(label: string, account: string): Failure {
  return { code: "denied", reason: `${label} doesn't let ${account} use its tools through an agent.`, recovery: "connect" }
}
