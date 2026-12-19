import {
  AGENT, METRIC_KIND, metricSchema, ROW_STATUS, SETUP_STAGE, SETUP_STAGES,
  type Metric, type MetricKind, type Row, type Session, type Settings, type SetupStage,
} from "@workbench/contracts"

import { weekOf } from "../domain/week.ts"

/** Where events go. */
export interface Tracking {
  /** Rejects when the destination didn't answer. A refused event would be refused again. */
  send(event: Metric, signal: AbortSignal): Promise<"accepted" | "refused">
}

/** One change of one record by the interactive agent, as its receipt names it. */
export interface Write {
  readonly runId: string
  readonly operationId: string
}

/** Counts the changes an interactive agent makes, and how many of them the member saw in place. */
export interface WriteMeasures {
  /** The product confirmed the change. */
  saved(write: Write): void
  /** Exactly the record of this change was outlined on the visible page. Any other outcome isn't reported. */
  shown(write: Write): void
}

interface MetricsDependencies {
  /** Missing until this computer names a destination. Nothing is recorded or sent without one. */
  readonly tracking: Tracking | undefined
  readonly deviceId: string
  readonly setup: () => Settings["setup"]
  /** Turns an identifier into one that names nobody by itself. */
  readonly pseudonym: (text: string) => string
  readonly now: () => Date
  readonly failed: (error: unknown) => void
}

/** Events kept while the destination doesn't answer. The oldest go first. */
export const MAX_WAITING = 200

type Details<Kind extends MetricKind> = Omit<Extract<Metric, { kind: Kind }>, "kind" | "eventId" | "installation" | "atUtc">

/**
 * Reports how Workbench is used. Whoever calls it never waits and never hears of a failure. Every identifier leaves as
 * a pseudonym, and `metricSchema` has no field for anything else.
 */
export class Metrics implements WriteMeasures {
  readonly #deps: MetricsDependencies
  readonly #installation: string
  readonly #members = new Map<string, string>()
  readonly #recorded = new Set<string>()
  readonly #leaving = new AbortController()
  #waiting: Metric[] = []
  #sending = false
  #stage: SetupStage | undefined
  #running: string | undefined

  constructor(deps: MetricsDependencies) {
    this.#deps = deps
    this.#installation = deps.pseudonym(`installation:${deps.deviceId}`)
  }

  /** Workbench opened. */
  opened(): void {
    if (this.#deps.setup() === "new") this.#record(METRIC_KIND.installed, [], {})
    this.#reach(SETUP_STAGE.opened)
  }

  /** A row of the checklist changed. */
  observed({ tool, status }: Row): void {
    if (tool !== AGENT.claudeCode && tool !== AGENT.codex) return
    if (status === ROW_STATUS.installed) this.#reach(SETUP_STAGE.agentInstalled)
    if (status === ROW_STATUS.ready) this.#reach(SETUP_STAGE.agentReady)
  }

  /** An agent session opened or ended. */
  session({ id, exitCode }: Session): void {
    if (exitCode === undefined) {
      this.#running = id
      this.#record(METRIC_KIND.session, [id], {})
      this.worked()
    } else if (this.#running === id) {
      this.#running = undefined
    }
  }

  /** A product said which account its site is signed in to, or that there is none any more. */
  member(product: string, accountId: string | undefined): void {
    if (accountId === undefined) {
      this.#members.delete(product)
      return
    }
    this.#members.set(product, this.#memberKey(product, accountId))
    this.worked()
  }

  /** The member did something. It counts while an agent runs, once a week for each account. */
  worked(): void {
    for (const memberKey of this.#members.values()) this.#active(memberKey)
  }

  /** The running agent used a product with its own access. The site may be signed in to another account, or to none. */
  used(product: string, accountId: string): void {
    this.#active(this.#memberKey(product, accountId))
  }

  saved(write: Write): void {
    this.#record(METRIC_KIND.saved, [write.runId, write.operationId], { runId: this.#runKey(write) })
  }

  shown(write: Write): void {
    this.#record(METRIC_KIND.shown, [write.runId, write.operationId], { runId: this.#runKey(write) })
  }

  /** Leaving never waits for the destination. */
  dispose(): void {
    this.#leaving.abort()
  }

  /** Setup matters until the first session. Every start may reach the same stage again under the same event. */
  #reach(stage: SetupStage): void {
    if (this.#deps.setup() === "continued") return
    if (this.#stage !== undefined && SETUP_STAGES.indexOf(stage) <= SETUP_STAGES.indexOf(this.#stage)) return
    this.#stage = stage
    this.#record(METRIC_KIND.step, [stage], { stage })
  }

  #active(memberKey: string): void {
    if (this.#running === undefined) return
    this.#record(METRIC_KIND.active, [memberKey, weekOf(this.#deps.now())], { memberKey })
  }

  #memberKey(product: string, accountId: string): string {
    return this.#deps.pseudonym(`${product}:${accountId}`)
  }

  #runKey({ runId }: Write): string {
    return this.#deps.pseudonym(`${this.#installation}:${runId}`)
  }

  /** `names` tell events of one kind apart. The same write has the same names for `saved` and `shown`. */
  #record<Kind extends MetricKind>(kind: Kind, names: readonly string[], details: Details<Kind>): void {
    if (!this.#deps.tracking) return
    const eventId = `${kind}.${this.#deps.pseudonym([this.#installation, ...names].join(":"))}`
    if (this.#recorded.has(eventId)) return
    this.#recorded.add(eventId)
    const event = metricSchema.safeParse({
      kind, eventId, installation: this.#installation, atUtc: this.#deps.now().toISOString(), ...details,
    })
    if (!event.success) {
      this.#deps.failed(event.error)
      return
    }
    this.#waiting = [...this.#waiting, event.data].slice(-MAX_WAITING)
    void this.#send(this.#deps.tracking)
  }

  /** Sends what waits, in order. Without an answer the rest waits for the next event. */
  async #send(tracking: Tracking): Promise<void> {
    if (this.#sending) return
    this.#sending = true
    try {
      for (let event = this.#waiting[0]; event; event = this.#waiting[0]) {
        const answer = await tracking.send(event, this.#leaving.signal)
        const sent = event
        this.#waiting = this.#waiting.filter(waiting => waiting !== sent)
        if (answer === "refused") this.#deps.failed(new EventRefused())
      }
    } catch (error) {
      if (!this.#leaving.signal.aborted) this.#deps.failed(error)
    } finally {
      this.#sending = false
    }
  }
}

class EventRefused extends Error {
  override readonly name = "EventRefused"
}
