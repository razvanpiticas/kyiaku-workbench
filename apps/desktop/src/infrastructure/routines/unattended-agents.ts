import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import { PAID_SERVERS, type AgentAdapter } from "@workbench/agents"
import type { Agent, Result } from "@workbench/contracts"

import type { RoutineAgents, RoutineJob } from "../../application/routine-runner.ts"
import type { OpenSessionTools } from "../../application/sessions.ts"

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

  ready(agent: Agent, signal: AbortSignal): Promise<Result<undefined>> {
    return this.#adapter(agent).ready(signal, () => undefined)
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
