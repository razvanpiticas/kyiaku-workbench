import { TOOL_LABEL, type Agent, type Failure } from "@workbench/contracts"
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
      return await this.#send(url, { ...init, signal })
    } catch (error) {
      if (!signal.aborted) this.#lost = true
      throw error
    }
  }

  /** For requests whose answer still counts when nobody waits for the step any more. They have a time limit of their own. */
  apart(milliseconds: number): Fetch {
    const signal = AbortSignal.timeout(milliseconds)
    return async (url, init) => {
      try {
        return await this.#send(url, { ...init, signal })
      } catch (error) {
        this.#lost = true
        throw error
      }
    }
  }

  async #send(url: string | URL, init: RequestInit): Promise<Response> {
    const response = await this.#fetch(url, init)
    if (response.status >= SERVER_ERROR) this.#lost = true
    return response
  }
}

/** Nobody refused anything. There is no access, and only the member can give one. */
export function notConnected(label: string, agent: Agent): Failure {
  const name = TOOL_LABEL[agent]
  return {
    code: "invalid", recovery: "connect",
    reason: `The member hasn't connected ${name} to ${label}, or that access ended. Only the member can connect it, in Workbench under Settings, Products for ${name}.`,
  }
}

/** The product itself refused this account. */
export function accessDenied(label: string, account: string): Failure {
  return { code: "denied", reason: `${label} doesn't let ${account} use its tools through an agent.`, recovery: "connect" }
}
