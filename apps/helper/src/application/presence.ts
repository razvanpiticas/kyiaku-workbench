import { HELPER_PROTOCOL, type HelperStatus } from "@workbench/contracts"

export const CHECK_IN_INTERVAL_MS = 30_000

/** Remembers the last check-in where the desktop finds it when the helper doesn't run. */
export interface Heartbeat {
  beat(at: Date): Promise<void>
}

interface PresenceDependencies {
  readonly deviceId: string
  readonly version: string
  readonly heartbeat: Heartbeat
  readonly now: () => Date
}

/** The idle helper. It checks in and waits. It has no way to start an agent, a schedule or a job. */
export class Presence {
  readonly #deps: PresenceDependencies

  constructor(deps: PresenceDependencies) {
    this.#deps = deps
  }

  async checkIn(): Promise<HelperStatus> {
    const at = this.#deps.now()
    await this.#deps.heartbeat.beat(at)
    return { id: this.#deps.deviceId, protocol: HELPER_PROTOCOL, version: this.#deps.version, lastSeenUtc: at.toISOString() }
  }

  /** Checks in until it is stopped. A check-in that can't be recorded ends the helper instead of pretending it is there. */
  async stay(stopped: AbortSignal): Promise<void> {
    await this.checkIn()
    if (stopped.aborted) return
    await new Promise<void>((resolve, reject) => {
      const timer = setInterval(() => void this.checkIn().catch((error: unknown) => {
        clearInterval(timer)
        reject(error)
      }), CHECK_IN_INTERVAL_MS)
      stopped.addEventListener("abort", () => {
        clearInterval(timer)
        resolve()
      }, { once: true })
    })
  }
}
