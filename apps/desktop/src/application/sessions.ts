import {
  DEFAULT_PROFILE_ID, TOOL_LABEL,
  type Agent, type Failure, type OpenTab, type Profile, type Result, type Row, type Session, type SessionLink, type Settings, type Shell, type TypedAgent,
} from "@workbench/contracts"

import { PROBE_TIMEOUT_MS } from "./setup.ts"
import type { TerminalCommand, Terminals } from "./terminals.ts"

/** The program behind an agent's command that somebody typed in a tab. */
export interface JoinedAgent {
  readonly file: string
  /** Missing for a command that opens no session, and for one that couldn't be connected. */
  readonly connection?: {
    readonly args: readonly string[]
    readonly typed?: readonly string[]
    readonly env?: Readonly<Record<string, string>>
  }
  /** Why a session couldn't be connected. */
  readonly problem?: string
}

export interface SessionAgent {
  readonly tool: Agent
  /** Refuses an agent that isn't installed or signed in at this moment, and reports what it found either way. */
  ready(signal: AbortSignal, report: (row: Row) => void): Promise<Result<undefined>>
  /** Finds the agent that the shell would start, and connects it through the link if the command starts a session. */
  join(typed: Pick<TypedAgent, "args" | "env" | "folder">, openLink: () => Promise<Result<SessionLink>>, signal: AbortSignal): Promise<JoinedAgent | undefined>
  /** Brings the agent up to date apart from its sessions. The signal never ends an update that `began`. */
  update(signal: AbortSignal, began: () => void): Promise<void>
}

/** The tools that only one agent of one tab can use. */
export interface SessionTools {
  open(session: string): Promise<OpenSessionTools>
}

export interface OpenSessionTools {
  readonly link: SessionLink
  /** Cuts off everyone who used the link. It never works again. */
  close(): Promise<void>
}

/** Where a tab hears of an agent that is typed in it. */
export interface TabDoors {
  open(session: string, join: (typed: TypedAgent, left: AbortSignal) => Promise<JoinedAgent | undefined>): Promise<TabDoor>
}

export interface TabDoor {
  /** The shell and its programs get these. None of them is a secret. */
  readonly variables: Readonly<Record<string, string>>
  close(): Promise<void>
}

/** The shells of this computer. */
export interface Shells {
  /** The first one is the member's own. */
  readonly all: readonly Shell[]
  /** Starts a shell as any terminal does. `agent` runs in it first. */
  command(shell: Shell, start: { readonly folder: string, readonly variables: TabDoor["variables"], readonly agent: Agent | undefined }): TerminalCommand
}

export interface Processes {
  /** Resolves when the process ended, or when nobody waits any more. */
  gone(pid: number, signal: AbortSignal): Promise<void>
  /** Ends one that outlived its terminal. */
  end(pid: number): void
}

interface SessionsDependencies {
  readonly agents: readonly SessionAgent[]
  readonly shells: Shells
  readonly doors: TabDoors
  readonly tools: SessionTools
  readonly terminals: Pick<Terminals, "run">
  readonly processes: Processes
  readonly preferences: {
    readonly current: Pick<Settings, "folders" | "shell">
    opened(tab: { readonly folder: string, readonly shell?: string, readonly profile?: Profile }): Promise<Result<Settings>>
  }
  /** Where a tab starts as long as the member used no folder. */
  readonly start: string
  readonly isFolder: (folder: string) => Promise<boolean>
  readonly listener: {
    publish(state: SessionsState): void
    /** An agent begins or stops to work in a tab. */
    began(session: string, run: string): void
    stopped(run: string): void
    /** The tab is gone. */
    closed(session: string): void
    /** Receives the agent's state at the start, which may differ from what setup found earlier. */
    observed(profile: Profile, row: Row): void
    failed(entry: { readonly agent?: Agent, readonly step: "start" | "connect" | "update", readonly error: unknown }): void
  }
}

export interface SessionsState {
  readonly sessions: readonly Session[]
  /** The tab on screen. */
  readonly active?: string
}

interface Tab {
  session: Session
  readonly controller: AbortController
  /** True from the moment an agent asks to work here until it stopped. */
  taken: boolean
  /** The agent's process, until it ended by itself. */
  pid: number | undefined
  /** Ends with the tools of the agent that worked here last. */
  worked: Promise<void>
  /** Ends once nobody waits to be connected here any more. */
  asked: Promise<unknown>
  ended: Promise<void>
}

interface Starting {
  readonly agent: Agent
  readonly controller: AbortController
  readonly ended: Promise<unknown>
}

/** The tabs of the console. Each has the member's shell, and at most one agent at a time that is connected to Workbench. */
export class Sessions {
  readonly #deps: SessionsDependencies
  readonly #leaving = new AbortController()
  #tabs: readonly Tab[] = []
  #active: string | undefined
  readonly #starting = new Set<Starting>()
  readonly #updating = new Set<Agent>()
  readonly #watchers = new Set<() => void>()

  constructor(deps: SessionsDependencies) {
    this.#deps = deps
  }

  get state(): SessionsState {
    return { sessions: this.#tabs.map(({ session }) => session), ...(this.#active !== undefined && { active: this.#active }) }
  }

  /** The agents that are checked before their tab opens, unless the member gave them up. */
  get starting(): Agent[] {
    return [...this.#starting].filter(({ controller }) => !controller.signal.aborted).map(({ agent }) => agent)
  }

  /** Agents that replace their own program at this moment. */
  get updating(): Agent[] {
    return [...this.#updating]
  }

  /** Hears of every tab that comes or goes, and of every agent that begins or ends in one, until the returned function runs. */
  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => { this.#watchers.delete(watcher) }
  }

  async open({ folder, shell, agent }: OpenTab): Promise<Result<Session>> {
    const { preferences, shells, start } = this.#deps
    const place = await this.#firstFolder(folder === undefined ? [start, ...preferences.current.folders] : [folder])
    if (place === undefined) return refusal("invalid", "That folder isn’t there any more.", "review")
    const chosen = shells.all.find(({ id, connects }) => id === (shell ?? preferences.current.shell) && (agent === undefined || connects))
    const kind = chosen ?? shells.all.find(({ connects }) => connects)
    if (!kind || (shell !== undefined && !chosen)) return refusal("unsupported", "That shell isn’t on this computer.", "review")
    const profile = agent && { agent, profileId: DEFAULT_PROFILE_ID } as const
    const refused = profile && await this.#check(profile)
    if (refused) return refused
    if (this.#leaving.signal.aborted) return CANCELLED
    const saved = await preferences.opened({ folder: place, ...(shell !== undefined && { shell }), ...(profile && { profile }) })
    // Setup ends with the first agent, and only once that is saved. A shell alone opens on a full disk too.
    if (!saved.ok && agent) return saved
    return { ok: true, value: await this.#start(kind, place, agent) }
  }

  select(id: string): void {
    if (id === this.#active || !this.#tabs.some(({ session }) => session.id === id)) return
    this.#active = id
    this.#announce()
  }

  /** Ends this tab alone. */
  async close(id: string): Promise<void> {
    const tab = this.#tabs.find(({ session }) => session.id === id)
    tab?.controller.abort()
    await tab?.ended
    if (tab) this.#remove(tab)
  }

  /** Gives up every start that is still being checked. Tabs that are open stay. */
  async cancelStart(): Promise<void> {
    const starting = [...this.#starting]
    for (const { controller } of starting) controller.abort()
    await Promise.all(starting.map(({ ended }) => ended))
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    await this.cancelStart()
    for (const { controller } of this.#tabs) controller.abort()
    await Promise.all(this.#tabs.map(({ ended }) => ended))
  }

  async #firstFolder(folders: readonly string[]): Promise<string | undefined> {
    for (const folder of folders) if (await this.#deps.isFolder(folder)) return folder
    return undefined
  }

  /** Nothing comes back for an agent that is ready. */
  async #check(profile: Profile): Promise<{ ok: false, error: Failure } | undefined> {
    const controller = new AbortController()
    const checked = this.#ask(profile, AbortSignal.any([controller.signal, this.#leaving.signal]))
    const starting: Starting = { agent: profile.agent, controller, ended: checked }
    this.#starting.add(starting)
    try {
      return await checked
    } finally {
      this.#starting.delete(starting)
    }
  }

  async #ask(profile: Profile, cancelled: AbortSignal): Promise<{ ok: false, error: Failure } | undefined> {
    const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    try {
      const ready = await this.#agent(profile.agent).ready(AbortSignal.any([deadline, cancelled]), row => this.#deps.listener.observed(profile, row))
      if (cancelled.aborted) return CANCELLED
      return ready.ok ? undefined : ready
    } catch (error) {
      if (cancelled.aborted) return CANCELLED
      if (deadline.aborted) return refusal("timeout", "Check timed out", "retry")
      this.#deps.listener.failed({ agent: profile.agent, step: "start", error })
      return refusal("uncertain", "The session couldn't start.", "retry")
    }
  }

  async #start(shell: Shell, folder: string, agent: Agent | undefined): Promise<Session> {
    const { doors, shells, terminals, listener } = this.#deps
    const session: Session = { id: crypto.randomUUID(), shell, folder }
    const tab: Tab = { session, controller: new AbortController(), taken: false, pid: undefined, worked: Promise.resolve(), asked: Promise.resolve(), ended: Promise.resolve() }
    const door = await doors.open(session.id, (typed, left) => {
      const joined = this.#join(tab, typed, left)
      tab.asked = Promise.allSettled([tab.asked, joined])
      return joined
    })
    this.#tabs = [...this.#tabs, tab]
    this.#active = session.id
    const { signal } = tab.controller
    tab.ended = Promise.resolve()
      .then(() => terminals.run(session.id, shells.command(shell, { folder, variables: door.variables, agent }), signal))
      .catch((error: unknown) => {
        if (!signal.aborted) listener.failed({ step: "start", error })
        return -1
      })
      .then(async exitCode => {
        tab.controller.abort()
        await tab.asked
        await tab.worked
        if (tab.pid !== undefined) this.#deps.processes.end(tab.pid)
        await door.close()
        // A shell that the member left takes its tab along, as in any terminal. Anything else stays readable.
        if (exitCode === 0) this.#remove(tab)
        else this.#change(tab, { ...withoutAgent(tab.session), exitCode })
      })
    this.#announce()
    return session
  }

  /** Somebody typed an agent's command in a tab, or Workbench did. */
  async #join(tab: Tab, typed: TypedAgent, left: AbortSignal): Promise<JoinedAgent | undefined> {
    const signal = AbortSignal.any([tab.controller.signal, left, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    const opened: { tools?: OpenSessionTools, mine?: true } = {}
    const openLink = async (): Promise<Result<SessionLink>> => {
      if (tab.taken) return refusal("unsupported", "Another agent already works in this tab.", "review")
      tab.taken = opened.mine = true
      opened.tools = await this.#deps.tools.open(tab.session.id)
      return { ok: true, value: opened.tools.link }
    }
    let joined: JoinedAgent | undefined
    try {
      joined = await this.#agent(typed.agent).join(typed, openLink, signal)
      signal.throwIfAborted()
    } catch (error) {
      await opened.tools?.close()
      if (opened.mine) tab.taken = false
      if (!signal.aborted) this.#deps.listener.failed({ agent: typed.agent, step: "connect", error })
      throw error
    }
    if (joined?.connection && opened.tools) this.#work(tab, typed, opened.tools)
    else {
      await opened.tools?.close()
      if (opened.mine) tab.taken = false
    }
    return joined
  }

  /** The agent works in the tab until its process ended. */
  #work(tab: Tab, { agent, pid, folder }: TypedAgent, tools: OpenSessionTools): void {
    const { processes, preferences, listener } = this.#deps
    const id = crypto.randomUUID()
    const { signal } = tab.controller
    tab.pid = pid
    tab.worked = processes.gone(pid, signal).then(async () => {
      if (!signal.aborted) tab.pid = undefined
      await tools.close()
      tab.taken = false
      listener.stopped(id)
      // A tab that is being closed goes with its agent, so nobody takes it for one that ended by itself.
      if (!signal.aborted) this.#change(tab, withoutAgent(tab.session))
    })
    listener.began(tab.session.id, id)
    this.#change(tab, { ...tab.session, folder, agent: { tool: agent, run: id } })
    void preferences.opened({ folder })
    void this.#update(agent)
  }

  /** Runs beside the sessions and outlives them. An agent that can't be updated works as before. */
  async #update(agent: Agent): Promise<void> {
    const limit = AbortSignal.any([this.#leaving.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    try {
      await this.#agent(agent).update(limit, () => this.#updating.add(agent))
    } catch (error) {
      if (!this.#leaving.signal.aborted) this.#deps.listener.failed({ agent, step: "update", error })
    } finally {
      this.#updating.delete(agent)
    }
  }

  #agent(tool: Agent): SessionAgent {
    const agent = this.#deps.agents.find(candidate => candidate.tool === tool)
    if (!agent) throw new Error(`No agent ${TOOL_LABEL[tool]}`)
    return agent
  }

  #change(tab: Tab, session: Session): void {
    tab.session = session
    this.#announce()
  }

  /** The next tab takes its place on screen, or the one before it. */
  #remove(tab: Tab): void {
    const at = this.#tabs.indexOf(tab)
    if (at === -1) return
    this.#tabs = this.#tabs.filter(other => other !== tab)
    if (this.#active === tab.session.id) this.#active = (this.#tabs[at] ?? this.#tabs.at(-1))?.session.id
    this.#deps.listener.closed(tab.session.id)
    this.#announce()
  }

  #announce(): void {
    this.#deps.listener.publish(this.state)
    for (const watcher of this.#watchers) watcher()
  }
}

function withoutAgent({ agent: _agent, ...shell }: Session): Session {
  return shell
}

const CANCELLED = refusal("cancelled", "Cancelled", "retry")

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
