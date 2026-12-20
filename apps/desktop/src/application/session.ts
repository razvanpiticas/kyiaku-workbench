import type { Agent, Failure, Profile, Result, Row, Session as SessionState, SessionLink, Settings } from "@workbench/contracts"

import { PROBE_TIMEOUT_MS } from "./setup.ts"
import type { TerminalCommand, Terminals } from "./terminals.ts"

/** An agent that can be checked and started. */
export interface SessionAgent {
  readonly tool: Agent
  /** Refuses an agent that isn't installed or signed in at this moment, and reports what it found either way. */
  launch(link: SessionLink, signal: AbortSignal, report: (row: Row) => void): Promise<Result<TerminalCommand>>
  /** Brings the agent up to date apart from its sessions. The signal never ends an update that `began`. */
  update(signal: AbortSignal, began: () => void): Promise<void>
}

/** The tools that only one session's agent can use. */
export interface SessionTools {
  open(profile: Profile): Promise<OpenSessionTools>
}

export interface OpenSessionTools {
  readonly link: SessionLink
  /** Cuts off everyone who used the link. It never works again. */
  close(): Promise<void>
}

interface SessionDependencies {
  readonly agents: readonly SessionAgent[]
  readonly terminals: Pick<Terminals, "run">
  readonly tools: SessionTools
  readonly preferences: { begin(profile: Profile): Promise<Result<Settings>> }
  /** The folder the agent works in. */
  readonly folder: string
  readonly publish: (session: SessionState) => void
  /** Receives the agent's state at the start, which may differ from what setup found earlier. */
  readonly observed: (profile: Profile, row: Row) => void
  readonly log: { failure(entry: { agent: Agent, step: "session" | "update", error: unknown }): void }
}

interface Running {
  readonly session: SessionState
  readonly controller: AbortController
  readonly ended: Promise<void>
}

interface Starting {
  readonly agent: Agent
  readonly controller: AbortController
  readonly outcome: Promise<Result<SessionState>>
}

/** Runs one interactive agent at a time, started only by the member. */
export class Session {
  readonly #deps: SessionDependencies
  readonly #leaving = new AbortController()
  #starting: Starting | undefined
  #running: Running | undefined
  #latest: SessionState | undefined
  readonly #updating = new Set<Agent>()

  constructor(deps: SessionDependencies) {
    this.#deps = deps
  }

  /** The running session, or the one that ended last. */
  get latest(): SessionState | undefined {
    return this.#latest
  }

  /** The agent that is checked before its session opens, unless the member gave it up. */
  get starting(): Agent | undefined {
    return this.#starting?.controller.signal.aborted ? undefined : this.#starting?.agent
  }

  /** Agents that replace their own program at this moment. */
  get updating(): Agent[] {
    return [...this.#updating]
  }

  async start(profile: Profile): Promise<Result<SessionState>> {
    // A cancelled start may still be stopping its check.
    while (this.#starting?.controller.signal.aborted) await settled(this.#starting)
    if (this.#starting) {
      if (this.#starting.agent === profile.agent) return this.#starting.outcome
      return refusal("invalid", "Another agent is still starting.", "retry")
    }
    const controller = new AbortController()
    const outcome = this.#launch(profile, AbortSignal.any([controller.signal, this.#leaving.signal]))
      .finally(() => { this.#starting = undefined })
    this.#starting = { agent: profile.agent, controller, outcome }
    return outcome
  }

  /** Gives up a start that is still being checked. A running agent stays. */
  async cancelStart(): Promise<void> {
    if (!this.#starting) return
    this.#starting.controller.abort()
    await settled(this.#starting)
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    if (this.#starting) await settled(this.#starting)
    await this.#end()
  }

  async #launch(profile: Profile, cancelled: AbortSignal): Promise<Result<SessionState>> {
    const running = this.#running?.session
    if (running?.profile.agent === profile.agent) {
      const saved = await this.#deps.preferences.begin(profile)
      return saved.ok ? { ok: true, value: running } : saved
    }
    const checked = await this.#check(profile, cancelled)
    if (!checked.ok) return checked
    const { command, tools } = checked.value
    const refused = await this.#makeRoom(profile, cancelled)
    if (refused) {
      await tools.close()
      return refused
    }
    return { ok: true, value: this.#open(profile, command, tools) }
  }

  /** Nothing comes back once the new agent can take its place. */
  async #makeRoom(profile: Profile, cancelled: AbortSignal): Promise<Result<never> | undefined> {
    if (cancelled.aborted) return CANCELLED
    const saved = await this.#deps.preferences.begin(profile)
    if (!saved.ok) return saved
    if (cancelled.aborted) return CANCELLED
    // Only now is it certain that the new agent can take the place of the old one.
    await this.#end()
    return cancelled.aborted ? CANCELLED : undefined
  }

  async #check(profile: Profile, cancelled: AbortSignal): Promise<Result<{ command: TerminalCommand, tools: OpenSessionTools }>> {
    const agent = this.#agent(profile)
    const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    const limit = AbortSignal.any([deadline, cancelled])
    let tools: OpenSessionTools | undefined
    try {
      tools = await this.#deps.tools.open(profile)
      limit.throwIfAborted()
      const command = await agent.launch(tools.link, limit, row => this.#deps.observed(profile, row))
      if (command.ok) return { ok: true, value: { command: command.value, tools } }
      await tools.close()
      return cancelled.aborted ? CANCELLED : command
    } catch (error) {
      await tools?.close()
      if (cancelled.aborted) return CANCELLED
      if (deadline.aborted) return refusal("timeout", "Check timed out", "retry")
      this.#deps.log.failure({ agent: profile.agent, step: "session", error })
      return refusal("uncertain", "The session couldn't start.", "retry")
    }
  }

  #open(profile: Profile, command: TerminalCommand, tools: OpenSessionTools): SessionState {
    const session: SessionState = { id: crypto.randomUUID(), profile }
    const controller = new AbortController()
    this.#publish(session)
    const ended = this.#deps.terminals.run(session.id, { ...command, cwd: this.#deps.folder }, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) this.#deps.log.failure({ agent: profile.agent, step: "session", error })
        return -1
      })
      .then(async exitCode => {
        await tools.close()
        if (this.#running?.session.id === session.id) this.#running = undefined
        this.#publish({ ...session, exitCode })
      })
    this.#running = { session, controller, ended }
    void this.#update(profile)
    return session
  }

  /** Runs beside the session and outlives it. An agent that can't be updated works as before. */
  async #update(profile: Profile): Promise<void> {
    const { agent } = profile
    const limit = AbortSignal.any([this.#leaving.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    try {
      await this.#agent(profile).update(limit, () => this.#updating.add(agent))
    } catch (error) {
      if (!this.#leaving.signal.aborted) this.#deps.log.failure({ agent, step: "update", error })
    } finally {
      this.#updating.delete(agent)
    }
  }

  #agent(profile: Profile): SessionAgent {
    const agent = this.#deps.agents.find(({ tool }) => tool === profile.agent)
    if (!agent) throw new Error(`No agent ${profile.agent}`)
    return agent
  }

  async #end(): Promise<void> {
    this.#running?.controller.abort()
    await this.#running?.ended
  }

  #publish(session: SessionState): void {
    this.#latest = session
    this.#deps.publish(session)
  }
}

const CANCELLED = refusal("cancelled", "Cancelled", "retry")

/** Waits for the end of a start. Whoever asked for it hears how it went. */
function settled({ outcome }: Starting): Promise<unknown> {
  return outcome.catch(() => undefined)
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
