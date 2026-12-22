import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import { PAID_SERVERS, type AgentAdapter } from "@workbench/agents"
import { needWords, ROW_STATUS, type Agent, type Result, type Row } from "@workbench/contracts"

import type { RoutineAgents, RoutineJob } from "../../application/routine-runner.ts"
import type { AgentStanding } from "../../application/routines.ts"
import type { OpenSessionTools } from "../../application/sessions.ts"
import { isNewer } from "../../domain/versions.ts"

interface UnattendedAgentsDependencies {
  readonly agents: readonly AgentAdapter[]
  /** Holds one folder for each agent at work. */
  readonly folder: string
  /** Opens a private way to the products' tools for one run. */
  readonly open: (job: RoutineJob, signal: AbortSignal) => Promise<OpenSessionTools>
}

/** Starts the member's own Claude Code or Codex for one routine, with the products' tools and no page. */
export class UnattendedAgents implements RoutineAgents {
  readonly #deps: UnattendedAgentsDependencies

  constructor(deps: UnattendedAgentsDependencies) {
    this.#deps = deps
  }

  async ready(agent: Agent, signal: AbortSignal): Promise<Result<undefined>> {
    const { need } = await this.standing(agent, signal)
    return need ? { ok: false, error: { code: "unsupported", reason: needWords(need), recovery: "review" } } : { ok: true, value: undefined }
  }

  /** Checks the agent, which may ask more of it than a session does where somebody is there. */
  async standing(agent: Agent, signal: AbortSignal): Promise<AgentStanding> {
    const adapter = this.#adapter(agent)
    const { leastAlone } = adapter
    let row: Row | undefined
    const ready = await adapter.ready(signal, found => { row = found })
    const { status, version, accountLabel } = row ?? {}
    const standing = accountLabel === undefined ? {} : { account: accountLabel }
    if (status === ROW_STATUS.missing) return { need: { kind: "missing", agent } }
    if (version !== undefined && leastAlone !== undefined && isNewer(leastAlone, version)) return { ...standing, need: { kind: "tooOld", agent, version, least: leastAlone } }
    if (ready.ok) return standing
    return { need: status === ROW_STATUS.installed ? { kind: "signedOut", agent } : { kind: "unread", agent, reason: ready.error.reason } }
  }

  async work(job: RoutineJob, signal: AbortSignal): Promise<Result<undefined>> {
    const tools = await this.#deps.open(job, signal)
    try {
      const folder = await mkdtemp(join(this.#deps.folder, "work-"))
      try {
        const named = job.paidServices.map(service => service.toLowerCase())
        return await this.#adapter(job.agent).work({ prompt: job.prompt, link: tools.link, folder, without: PAID_SERVERS.filter(({ id }) => !named.includes(id)) }, signal)
      } finally {
        // What the agent wrote while it worked goes with its folder. One that something still holds goes with the next start.
        await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)
      }
    } finally {
      await tools.close()
    }
  }

  #adapter(tool: Agent): AgentAdapter {
    const adapter = this.#deps.agents.find(agent => agent.tool === tool)
    if (!adapter) throw new Error(`Workbench knows no agent ${tool}`)
    return adapter
  }
}
