import {
  AGENT, ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Agent, type Failure, type Profile, type Result, type Row, type RowEvent, type SetupAction, type SetupRequest, type Tool,
} from "@workbench/contracts"

import { SetupOperations, type Admission } from "../domain/setup.ts"

/** One tool on the checklist. Actions missing from `supported` are never offered. */
export interface SetupTool {
  readonly tool: Tool
  readonly supported: readonly SetupAction[]
  run: Step
  /** Undoes an Enable that ended just before its Cancel arrived. Without it, what is done stays. */
  takeBack?(): Promise<Result<Row>>
}

type Step = (request: SetupRequest, signal: AbortSignal, report: (row: Row) => void) => Promise<Result<Row>>

export interface SetupLog {
  failure(entry: { operationId: string, tool: Tool, action: SetupAction, error: unknown }): void
}

interface SetupDependencies {
  readonly device: string
  readonly tools: readonly SetupTool[]
  readonly log: SetupLog
  readonly publish: (event: RowEvent) => void
}

interface Running {
  readonly request: SetupRequest
  readonly controller: AbortController
  readonly outcome: Promise<Result<Row>>
}

export const PROBE_TIMEOUT_MS = 15_000
const PREVIEW_TIMEOUT_MS = 30_000
const DISCONNECT_TIMEOUT_MS = 30_000

/** Checks and Disconnect have a deadline. An installation watches its own transfers, and a member may take any time to sign in. */
const DEADLINE_MS: Partial<Record<SetupAction, number>> = {
  [SETUP_ACTION.probe]: PROBE_TIMEOUT_MS,
  [SETUP_ACTION.test]: PROBE_TIMEOUT_MS,
  [SETUP_ACTION.preview]: PREVIEW_TIMEOUT_MS,
  [SETUP_ACTION.disconnect]: DISCONNECT_TIMEOUT_MS,
}

const READS: ReadonlySet<SetupAction> = new Set([SETUP_ACTION.probe, SETUP_ACTION.test, SETUP_ACTION.preview])

export class Setup {
  readonly #operations = new SetupOperations()
  readonly #running = new Map<string, Running>()
  readonly #latest = new Map<string, RowEvent>()
  readonly #tools: ReadonlyMap<Tool, SetupTool>
  readonly #deps: SetupDependencies
  readonly #leaving = new AbortController()

  constructor(deps: SetupDependencies) {
    this.#deps = deps
    this.#tools = new Map(deps.tools.map(tool => [tool.tool, tool]))
  }

  async run(input: SetupRequest): Promise<Result<Row>> {
    const request = { ...input, profile: ownerOf(input) }
    const tool = this.#tools.get(request.tool)
    if (!tool) return refusal("unsupported", `${TOOL_LABEL[request.tool]} isn't available in this version.`, "instructions")
    if (request.action === SETUP_ACTION.cancel) return this.#cancel(tool, request)
    if (!tool.supported.includes(request.action)) {
      return refusal("unsupported", `${TOOL_LABEL[request.tool]} doesn't support this step here.`, "instructions")
    }

    const admission = this.#admit(request)
    switch (admission.kind) {
      case "joined":
        return this.#outcomeOf(admission.operationId)
      case "busy": {
        if (admission.running.action === SETUP_ACTION.probe) return this.#runAfter(admission.running.operationId, input)
        const current = this.#latest.get(rowKey(request.profile, request.tool))
        if (request.action === SETUP_ACTION.probe && current) return { ok: true, value: current.row }
        return refusal("invalid", `Another ${TOOL_LABEL[request.tool]} step is still running.`, "retry")
      }
      case "started": return this.#begin(tool, request, (...step) => tool.run(...step))
    }
  }

  /** Shows what a check outside setup found. A step that is still running reports its own result. */
  observe(profile: Profile, row: Row): void {
    const tool = this.#tools.get(row.tool)
    if (!tool) throw new Error(`No tool ${row.tool}`)
    const observed = { profile, tool: row.tool, operationId: crypto.randomUUID(), action: SETUP_ACTION.probe }
    const request = { ...observed, profile: ownerOf(observed) }
    if (this.#admit(request).kind !== "started") return
    this.#operations.release(request.operationId)
    this.#publish(tool, request, row)
  }

  /** What the member started and leaving would cancel. A check only reads, so nothing is lost with it. */
  get steps(): Pick<SetupRequest, "tool" | "action">[] {
    return [...this.#running.values()]
      .filter(({ request: { action } }) => !READS.has(action))
      .map(({ request: { tool, action } }) => ({ tool, action }))
  }

  replay(): RowEvent[] {
    return [...this.#latest.values()]
  }

  async dispose(): Promise<void> {
    const running = [...this.#running.values()]
    this.#leaving.abort()
    for (const { controller } of running) controller.abort()
    await Promise.allSettled(running.map(({ outcome }) => outcome))
  }

  #begin(tool: SetupTool, request: SetupRequest, step: Step): Promise<Result<Row>> {
    const controller = new AbortController()
    const outcome = this.#execute(tool, request, step, controller)
    this.#running.set(request.operationId, { request, controller, outcome })
    return outcome
  }

  async #cancel(tool: SetupTool, request: SetupRequest): Promise<Result<Row>> {
    const running = this.#running.get(request.operationId)
    if (running) {
      running.controller.abort()
      return running.outcome
    }
    const latest = this.#latest.get(rowKey(request.profile, request.tool))
    const takeBack = tool.takeBack?.bind(tool)
    if (takeBack && latest?.operationId === request.operationId && latest.action === SETUP_ACTION.enable && !latest.failure) {
      const late = { ...request, action: latest.action }
      if (this.#admit(late).kind === "started") return this.#begin(tool, late, takeBack)
    }
    return latest ? { ok: true, value: latest.row } : refusal("stale", "That step already ended.", "retry")
  }

  #admit({ operationId, profile, tool, action }: SetupRequest): Admission {
    return this.#operations.admit({
      operationId, device: this.#deps.device, profile: profileKey(profile), tool, action,
      // A program belongs to the computer. The optional tools are installed into one agent's profile.
      installation: isAgent(tool) ? tool : rowKey(profile, tool),
    })
  }

  /** Every visit to Settings checks the rows, and a button pressed before the window heard of that must not do nothing. */
  async #runAfter(check: string, input: SetupRequest): Promise<Result<Row>> {
    await this.#outcomeOf(check)
    return this.#leaving.signal.aborted ? refusal("cancelled", "Cancelled", "retry") : this.run(input)
  }

  #outcomeOf(operationId: string): Promise<Result<Row>> {
    const running = this.#running.get(operationId)
    if (!running) throw new Error(`Operation ${operationId} was admitted without running`)
    return running.outcome
  }

  async #execute(tool: SetupTool, request: SetupRequest, step: Step, controller: AbortController): Promise<Result<Row>> {
    const previous = this.#latest.get(rowKey(request.profile, request.tool))?.row
    this.#publish(tool, request, {
      ...idle(previous, request.tool),
      status: request.action === SETUP_ACTION.probe ? ROW_STATUS.checking : ROW_STATUS.working,
    })
    try {
      const result = await this.#attempt(tool, request, step, controller.signal)
      if (result.ok) {
        this.#publish(tool, request, result.value)
        return result
      }
      const actual = request.action === SETUP_ACTION.probe
        ? idle(previous, request.tool)
        : await this.#reconcile(tool, request, previous)
      this.#publish(tool, request, {
        ...actual,
        status: result.error.code === "cancelled" ? ROW_STATUS.cancelled : ROW_STATUS.failed,
      }, result.error)
      return result
    } finally {
      this.#operations.release(request.operationId)
      this.#running.delete(request.operationId)
    }
  }

  async #attempt(tool: SetupTool, request: SetupRequest, step: Step, cancelled: AbortSignal): Promise<Result<Row>> {
    const deadline = new AbortController()
    const limit = DEADLINE_MS[request.action]
    const timer = limit === undefined ? undefined : setTimeout(() => deadline.abort(), limit)
    try {
      const result = await step(request, AbortSignal.any([cancelled, deadline.signal]), row => {
        if (this.#operations.accepts(request.operationId) && !cancelled.aborted) this.#publish(tool, request, row)
      })
      if (result.ok) return result
      return this.#interrupted(cancelled, deadline.signal) ?? result
    } catch (error) {
      const interrupted = this.#interrupted(cancelled, deadline.signal)
      if (interrupted) return interrupted
      this.#deps.log.failure({ operationId: request.operationId, tool: request.tool, action: request.action, error })
      return refusal("uncertain", "The step stopped unexpectedly.", "retry")
    } finally {
      clearTimeout(timer)
    }
  }

  #interrupted(cancelled: AbortSignal, deadline: AbortSignal): Result<Row> | undefined {
    if (cancelled.aborted) return refusal("cancelled", "Cancelled", "retry")
    if (deadline.aborted) return refusal("timeout", "Check timed out", "retry")
    return undefined
  }

  /** An interrupted step may have changed the computer, so the row shows what is there now. Leaving doesn't wait for that. */
  async #reconcile(tool: SetupTool, request: SetupRequest, previous: Row | undefined): Promise<Row> {
    const probe = { ...request, action: SETUP_ACTION.probe }
    const result = await this.#attempt(tool, probe, (...step) => tool.run(...step), this.#leaving.signal)
    return result.ok ? result.value : idle(previous, request.tool)
  }

  #publish(tool: SetupTool, request: SetupRequest, row: Row, failure?: Failure): void {
    const event: RowEvent = {
      type: "row",
      profile: request.profile,
      operationId: request.operationId,
      action: request.action,
      row,
      supported: [...tool.supported],
      ...(failure && { failure }),
    }
    this.#latest.set(rowKey(request.profile, request.tool), event)
    this.#deps.publish(event)
  }
}

/** What is known about a tool apart from its current step. */
function idle(row: Row | undefined, tool: Tool): Row {
  if (!row) return { tool, status: ROW_STATUS.checking, prerequisites: [] }
  const { plan: _plan, progress: _progress, terminal: _terminal, ...known } = row
  return { ...known, status: ROW_STATUS.checking }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}

/** An agent's own row always describes that agent, whichever one is selected. */
function ownerOf({ tool, profile }: SetupRequest): Profile {
  return isAgent(tool) ? { ...profile, agent: tool } : profile
}

function isAgent(tool: Tool): tool is Agent {
  return tool === AGENT.claudeCode || tool === AGENT.codex
}

function profileKey(profile: Profile): string {
  return `${profile.agent}/${profile.profileId}`
}

function rowKey(profile: Profile, tool: Tool): string {
  return `${profileKey(profile)}/${tool}`
}
