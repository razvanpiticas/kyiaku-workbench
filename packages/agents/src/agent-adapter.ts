import {
  ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Agent, type Result, type Row, type SessionLink, type SetupAction, type SetupRequest, type SignInMethod,
} from "@workbench/contracts"
import { run, SetupFailure, type Command, type Completed, type Environment } from "@workbench/programs"

import { settle, unsupported } from "./failure.ts"
import { currentPlatform, type AgentCommand, type AgentHost, type Platform, type ProductServer } from "./host.ts"
import type { InstalledAgents } from "./installed-agents.ts"
import { ReviewedInstall, type PreparedInstall } from "./reviewed-install.ts"
import { runInTerminal } from "./terminal-step.ts"

/** What a check reads from the computer. */
export type AgentState = Omit<Row, "prerequisites" | "signInMethods">

export interface SignInOption extends SignInMethod {
  /** What the agent's own command calls it. */
  readonly argument: string
}

export interface SignInRequest {
  readonly host: AgentHost
  readonly signal: AbortSignal
  /** Set when the agent has several methods. */
  readonly method: string | undefined
  /** Shows the command's terminal beside the agent's row until it ends. */
  runInTerminal(command: Command): Promise<void>
}

/** An agent's command as the member typed it in a shell. */
export interface TypedCommand {
  readonly args: readonly string[]
  /** The shell's own, which decides which program and which profile it is. */
  readonly env: Environment
  readonly folder: string
}

export interface LaunchRequest {
  readonly host: AgentHost
  /** Runs in the member's folder, because a project can have tool servers and plugins of its own. */
  readonly command: AgentCommand
  readonly typed: readonly string[]
  readonly link: SessionLink
  /** Servers beside the products' that the agent may not use here, whatever its profile says. */
  readonly without: readonly ProductServer[]
  /** False when nobody is there to approve what the agent does with the products' tools. */
  readonly attended: boolean
  readonly signal: AbortSignal
}

/** How an agent does one piece of work without anybody there. It reads what to do from its input. */
export interface UnattendedWork {
  /** They go behind the ones of its connection. */
  readonly args: readonly string[]
  /** The first version that knows them. Missing when every version does that Workbench can use. */
  readonly least?: string
  /** Why the work failed, in the agent's own words. Nothing comes back when it didn't fail. */
  failureOf(end: Completed): string | undefined
}

export interface UnattendedJob {
  readonly prompt: string
  /** Leads to the products' tools alone. */
  readonly link: SessionLink
  readonly folder: string
  readonly without: readonly ProductServer[]
}

/** What connects an agent to its session. */
export interface Connection {
  /** They go in front of what the member typed. */
  readonly args: readonly string[]
  /** What the member typed, when something in it had to change. */
  readonly typed?: readonly string[]
  /** Variables for the agent itself. */
  readonly env?: Readonly<Record<string, string>>
}

/** The program behind a typed command. */
export interface JoinedAgent {
  readonly file: string
  /** Missing for a command that opens no session, such as one that shows the version. */
  readonly connection?: Connection
  /** Why a session couldn't be connected. */
  readonly problem?: string
}

/** What differs between agents. */
export interface AgentProvider {
  readonly tool: Agent
  /** What the agent needs on this system, installed or not. */
  prerequisites(platform: Platform): string[]
  /** Reads the state of an agent that is there. */
  probe(host: AgentHost, command: AgentCommand, signal: AbortSignal): Promise<AgentState>
  /** Resolves and verifies the publisher's metadata. Changes nothing on the computer. */
  prepare(host: AgentHost, platform: Platform, signal: AbortSignal, version?: string): Promise<PreparedInstall>
  /** Empty when the provider's own page offers every choice. */
  readonly signInMethods: readonly SignInOption[]
  signIn(request: SignInRequest): Promise<void>
  /** Says whether a typed command starts the agent at work, and not one of its commands for settings and the like. */
  startsSession(args: readonly string[]): boolean
  /** The link to the session's own tools, and no other connection to the products. The profile stays as it is, and counts as it is. */
  connect(request: LaunchRequest): Promise<Connection>
  unattended(): UnattendedWork
  /** Brings the agent up to date apart from its sessions, for one that would otherwise do it inside them. Resolves at the end. */
  update?(host: AgentHost, signal: AbortSignal, began: () => void): Promise<void>
}

export class AgentAdapter {
  readonly tool: Agent
  readonly supported: readonly SetupAction[] = [
    SETUP_ACTION.probe, SETUP_ACTION.preview, SETUP_ACTION.install, SETUP_ACTION.cancel, SETUP_ACTION.signIn, SETUP_ACTION.test,
  ]
  readonly #provider: AgentProvider
  readonly #host: AgentHost
  readonly #agents: InstalledAgents
  readonly #installation: ReviewedInstall

  constructor(provider: AgentProvider, host: AgentHost, agents: InstalledAgents) {
    this.tool = provider.tool
    this.#provider = provider
    this.#host = host
    this.#agents = agents
    this.#installation = new ReviewedInstall({
      probe: signal => this.#probe(signal),
      prepare: (signal, version) => provider.prepare(host, requirePlatform(), signal, version),
    })
  }

  run(request: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Result<Row>> {
    return settle(() => {
      switch (request.action) {
        case SETUP_ACTION.probe:
          return this.#probe(signal)
        case SETUP_ACTION.preview:
          return this.#installation.preview(signal)
        case SETUP_ACTION.install:
          return this.#installation.install(request.planId, signal, report)
        case SETUP_ACTION.signIn:
          return this.#signIn(request, signal, report)
        case SETUP_ACTION.test:
          return this.#test(signal)
        default:
          throw new Error(`${this.tool} was asked to ${request.action}`)
      }
    })
  }

  /** The first version that works without anybody there. Nothing comes back when each of them does. */
  get leastAlone(): string | undefined {
    return this.#provider.unattended().least
  }

  /** Checks the agent again and reports what it found. Refuses one that isn't installed or signed in. */
  ready(signal: AbortSignal, report: (row: Row) => void): Promise<Result<undefined>> {
    return settle(async () => {
      const row = await this.#probe(signal)
      report(row)
      const { status } = row
      if (status === ROW_STATUS.missing) throw missing(this.tool)
      if (status !== ROW_STATUS.ready) {
        throw signedOut(this.tool)
      }
      return undefined
    })
  }

  /**
   * Finds the program behind a typed command, and connects it when it starts a session. Nothing comes back when the
   * agent isn't installed. One that can't be connected still runs, as it would in any other terminal.
   */
  async join({ args, env, folder }: TypedCommand, openLink: () => Promise<Result<SessionLink>>, signal: AbortSignal): Promise<JoinedAgent | undefined> {
    const command = await this.#agents.find(this.tool, signal, env)
    if (!command) return undefined
    const { file } = command
    if (!this.#provider.startsSession(args)) return { file }
    const link = await openLink()
    if (!link.ok) return { file, problem: link.error.reason }
    const connected = await settle(() =>
      this.#provider.connect({ host: this.#host, command: { ...command, cwd: folder }, typed: args, link: link.value, without: [], attended: true, signal }))
    return connected.ok ? { file, connection: connected.value } : { file, problem: connected.error.reason }
  }

  /**
   * Starts the agent once for one piece of work, in the member's own profile, and waits until it ended by itself. Aborting
   * ends it with everything it started, and rejects. It doesn't outlive Workbench, whose tools it needs.
   */
  work({ prompt, link, folder, without }: UnattendedJob, signal: AbortSignal): Promise<Result<undefined>> {
    return settle(async () => {
      const found = await this.#agents.find(this.tool, signal)
      if (!found) throw missing(this.tool)
      const command = { ...found, cwd: folder }
      const connection = await this.#provider.connect({ host: this.#host, command, typed: [], link, without, attended: false, signal })
      const { args, failureOf } = this.#provider.unattended()
      const end = await run({ ...command, args: [...connection.args, ...args], env: { ...command.env, ...connection.env }, endsWithUs: true }, signal, prompt)
      const failure = failureOf(end)
      if (failure !== undefined) throw new SetupFailure("uncertain", failure, "retry")
      return undefined
    })
  }

  /** The signal gives up only the question whether there is an update to make, and `began` hears that there is one. */
  async update(signal: AbortSignal, began: () => void): Promise<void> {
    const { update } = this.#provider
    if (update) await this.#agents.update(this.tool, () => update(this.#host, signal, began))
  }

  async #probe(signal: AbortSignal): Promise<Row> {
    const platform = currentPlatform()
    const state = await this.#read(signal)
    const methods = this.#provider.signInMethods.map(({ id, label }) => ({ id, label }))
    return {
      ...state,
      prerequisites: platform ? this.#provider.prerequisites(platform) : [],
      ...(state.status === ROW_STATUS.installed && methods.length > 1 && { signInMethods: methods }),
    }
  }

  #read(signal: AbortSignal): Promise<AgentState> {
    return this.#agents.read(this.tool, signal, async () => {
      const command = await this.#agents.find(this.tool, signal)
      return command ? this.#provider.probe(this.#host, command, signal) : { tool: this.tool, status: ROW_STATUS.missing }
    })
  }

  async #test(signal: AbortSignal): Promise<Row> {
    const row = await this.#probe(signal)
    if (row.status === ROW_STATUS.installed) throw signedOut(this.tool)
    return row
  }

  async #signIn({ operationId, signInMethod }: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Row> {
    const before = await this.#probe(signal)
    // The member may have signed in from a terminal since the row was drawn.
    if (before.status !== ROW_STATUS.installed) return before
    const { signInMethods: _, ...row } = before
    await this.#provider.signIn({
      host: this.#host,
      signal,
      method: signInMethod,
      runInTerminal: command => runInTerminal({ host: this.#host, operationId, signal, row, report }, command),
    })
    const after = await this.#probe(signal)
    if (after.status !== ROW_STATUS.ready) {
      throw new SetupFailure("denied", `The sign-in to ${TOOL_LABEL[this.tool]} wasn't completed.`, "signIn")
    }
    return after
  }
}

function requirePlatform(): Platform {
  const platform = currentPlatform()
  if (!platform) throw unsupported("Unsupported platform")
  return platform
}

function missing(tool: Agent): SetupFailure {
  return new SetupFailure("unsupported", `${TOOL_LABEL[tool]} isn't installed any more.`, "review")
}

function signedOut(tool: Agent): SetupFailure {
  return new SetupFailure("denied", `${TOOL_LABEL[tool]} is signed out.`, "signIn")
}
