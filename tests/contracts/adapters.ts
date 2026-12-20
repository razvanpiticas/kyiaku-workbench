import { join } from "node:path"

import { createAgentTools, type AgentHost, type AgentTools } from "@workbench/agents"
import type { Agent, Row, SetupAction, SetupRequest, Tool } from "@workbench/contracts"
import { vi } from "vitest"

import { Computer } from "../fixtures/computer.ts"
import { recordedPublishers, type Routes } from "../fixtures/publishers.ts"

interface Options {
  readonly agent?: Agent
  readonly planId?: string
  readonly signInMethod?: string
  readonly signal?: AbortSignal
}

/** Real adapters on a throwaway computer, with the publishers' recorded answers in place of the network. */
export class Adapters {
  readonly computer: Computer
  routes: Routes
  requested: string[] = []
  readonly openExternal = vi.fn<AgentHost["openExternal"]>().mockResolvedValue()
  readonly terminal = vi.fn<AgentHost["terminal"]>().mockResolvedValue(0)
  /** Made once, like the app does it. */
  readonly tools: AgentTools

  private constructor(computer: Computer, routes: Routes) {
    this.computer = computer
    this.routes = routes
    this.tools = createAgentTools(this.host())
  }

  static async create(): Promise<Adapters> {
    return new Adapters(await Computer.create(), await recordedPublishers())
  }

  host(): AgentHost {
    const { computer, openExternal, terminal } = this
    return {
      environment: () => Promise.resolve({ ...computer.env }),
      fetch: (url, { signal }) => {
        this.requested.push(url)
        signal.throwIfAborted()
        const body = this.routes[url]
        return body ? Promise.resolve(new Response(new Uint8Array(body))) : Promise.reject(new TypeError("no route"))
      },
      openExternal,
      terminal,
      neutralFolder: computer.home,
      downloadFolder: join(computer.data, "downloads"),
      version: "0.1.0",
      productServers: [{ id: "mentat", origin: "https://mcp.mentat.business" }, { id: "fuseki", origin: "https://mcp.fuseki.dev" }],
    }
  }

  adapter(tool: Tool) {
    const found = [...this.tools.agents, ...this.tools.profileTools].find(candidate => candidate.tool === tool)
    if (!found) throw new Error(`No adapter for ${tool}`)
    const rows: Row[] = []
    const run = (action: SetupAction, { agent = "claude-code", signal = new AbortController().signal, ...step }: Options = {}) => {
      const request: SetupRequest = { profile: { agent, profileId: "default" }, tool, action, operationId: crypto.randomUUID(), ...step }
      return found.run(request, signal, row => rows.push(row))
    }
    return { run, rows, supported: found.supported }
  }
}
