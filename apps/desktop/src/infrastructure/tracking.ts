import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

import type { Metric } from "@workbench/contracts"

import type { Tracking } from "../application/metrics.ts"

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** The environment variable that names the destination. No build sets it. */
export const TRACKING_VARIABLE = "WORKBENCH_TRACKING_URL"

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"])

const ACCEPTED = 202
const SERVER_ERROR = 500
/** The same limits as Kyiaku's own sender: three tries of 2 seconds, with a growing wait between them. */
const ATTEMPTS = 3
const ATTEMPT_TIMEOUT_MS = 2000
const FIRST_WAIT_MS = 200

/** Reads where events go. Only this computer itself may receive them without encryption. */
export function trackingAddress(value: string | undefined): URL | undefined {
  if (value === undefined || value === "") return undefined
  const address = URL.parse(value)
  const safe = address?.protocol === "https:" || (address?.protocol === "http:" && LOOPBACK.has(address.hostname))
  // The value may hold a credential, so the error doesn't repeat it.
  if (!address || !safe || address.username || address.password) throw new Error(`${TRACKING_VARIABLE} isn't an https address`)
  return address
}

/** Posts one event at a time to the destination this computer names. */
export class HttpTracking implements Tracking {
  readonly #address: string
  readonly #fetch: Fetch

  constructor(address: URL, fetch: Fetch) {
    this.#address = address.href
    this.#fetch = fetch
  }

  async send(event: Metric, signal: AbortSignal): Promise<"accepted" | "refused"> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { status } = await this.#fetch(this.#address, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(event),
          // An event never goes on to an address nobody chose.
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
        })
        if (status === ACCEPTED) return "accepted"
        if (status < SERVER_ERROR) return "refused"
        throw new Error(`The destination answered ${status}`)
      } catch (error) {
        if (signal.aborted || attempt === ATTEMPTS) throw error
        await delay(FIRST_WAIT_MS * 2 ** (attempt - 1), undefined, { signal })
      }
    }
  }
}

/** Hides an identifier. Whoever knows the identifier already can compute the same value and join the two. */
export function pseudonym(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}
