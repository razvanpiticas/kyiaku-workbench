import { AGENT, TOOL_LABEL, type Agent, type AgentState, type AgentTab, type AgentTabs as AgentTabList, type AskedAbout, type SendOutcome, type StartableAgent, type StartAnswer } from "@workbench/contracts"

import type { Console, TabStanding } from "./agent-tabs-ports.ts"
import { nameOf, type AgentWork } from "./agent-work.ts"
import { UnsentText } from "./unsent-text.ts"

/** An agent that said nothing of itself this long after its start never will. */
const SILENT_AFTER_MS = 10_000
/** Codex on Windows takes the words as single keys, 500 of them in up to three seconds. */
const TYPED_WITHIN_MS = 10_000
/** Codex takes an Enter soon after pasted keys as a new line. */
const BEFORE_ENTER_MS = 200
const BEGUN_WITHIN_MS = 5000
/** The shell of a new tab starts first, and then the agent in it. */
const JOINED_WITHIN_MS = 30_000
/** An agent stops well within this. */
const STOPS_WITHIN_MS = 2000
/** What it gives back into its line stands there well within this. */
const GIVES_BACK_WITHIN_MS = 500

const ENTER = "\r"
const ESCAPE = "\x1b"
/** Takes away one line in every agent, and ends none. Ctrl+C soon after another one does. */
const CLEAR = "\x15"
const pasted = (words: string) => `\x1b[200~${words}\x1b[201~`
const NOTHING_SAID: AgentState = { activity: null, says: null, isOffline: false, speaks: false, line: "Unread", letters: 0, takesPaste: false }
const AGENTS = Object.fromEntries(Object.values(AGENT).map(agent => [TOOL_LABEL[agent], agent])) as Readonly<Record<StartableAgent, Agent>>

interface AgentTabsDependencies {
  readonly console: Console
  readonly work: AgentWork
  /** Something that `list` answers is different now. */
  readonly changed: () => void
}

/** One start of an agent in a tab. */
interface OpenAgent {
  /** The tab. */
  readonly tab: string
  /** This start. */
  readonly id: string
  readonly agent: Agent
  readonly unsent: UnsentText
  readonly silence: NodeJS.Timeout
  state: AgentState
  isSilent: boolean
  /** Workbench types into it at this moment. */
  isHanding: boolean
  /** Workbench stops it at this moment. */
  isStopping: boolean
  /** How many letters Workbench handed over last. Undefined once the member typed something after them. */
  handed: number | undefined
}

/** The agents in the console's tabs, as a page of the product may ask one for something: which are free, and one line for one of them. */
export class AgentTabs {
  readonly #deps: AgentTabsDependencies
  readonly #open = new Map<string, OpenAgent>()
  /** Which agent the founder chose for a project, or for the looks, for as long as Workbench runs. */
  readonly #chosen = new Map<string, string>()
  readonly #waiting = new Set<() => void>()
  readonly #unwatch: () => void
  #told = JSON.stringify([[], []])

  constructor(deps: AgentTabsDependencies) {
    this.#deps = deps
    this.#unwatch = deps.console.watch({
      changed: () => this.#look(),
      told: (tab, state) => this.#heard(tab, state),
      typed: (tab, data) => this.#typed(tab, data),
    })
    this.#look()
  }

  /** `tabId` is the one that a request about this goes to: the one that worked on it last or was chosen since, else one that was chosen before, else the only one. */
  list(about: AskedAbout): AgentTabList {
    const tabs = this.#tabs()
    const last = this.#deps.work.lastOn(about)
    const wanted = [last === undefined ? undefined : this.#open.get(last)?.id, this.#chosen.get(nameOf(about)), tabs.length === 1 ? tabs[0]?.id : undefined]
    return { tabs, tabId: wanted.find(id => tabs.some(tab => tab.id === id)) ?? null }
  }

  choose(about: AskedAbout, tabId: string): void {
    const agent = this.#find(tabId)
    if (!agent) return
    this.#chosen.set(nameOf(about), tabId)
    this.#deps.work.chosen(about, agent.tab)
    this.#deps.changed()
  }

  /** Types one line into an agent's tab, as the founder would. Whether it is free is asked again here, because the page may be behind. */
  async send(tabId: string, words: string): Promise<SendOutcome> {
    const agent = this.#find(tabId)
    if (!agent) return "Gone"
    if (agent.isHanding || agent.isStopping || this.#stateOf(agent) !== "Ready") return "Busy"
    if (agent.unsent.holdsText) return "UnsentText"
    agent.isHanding = true
    try {
      return await this.#hand(agent, words)
    } finally {
      agent.isHanding = false
      this.#announce()
    }
  }

  /** Opens a tab with an agent. The refusal is the sentence that the console itself would show. */
  async start(about: AskedAbout, name: StartableAgent): Promise<StartAnswer> {
    const opened = await this.#deps.console.open(AGENTS[name])
    if (!opened.ok) return { tabId: null, refusal: opened.error.reason }
    const tab = opened.value.id
    const isThere = () => this.#deps.console.tabs.some(({ id }) => id === tab)
    await this.#until(() => this.#open.has(tab) || !isThere(), JOINED_WITHIN_MS)
    const agent = this.#open.get(tab)
    if (!agent) return { tabId: null, refusal: isThere() ? `${name} didn't start. Its tab says why.` : "The tab was closed." }
    this.choose(about, agent.id)
    return { tabId: agent.id, refusal: null }
  }

  /** Stops what an agent does in a run, as the founder would in its tab. What it still sends for it passes nowhere. */
  stop(runId: string): void {
    const tab = this.#deps.work.tabOf(runId)
    this.#deps.work.stopped(runId)
    const agent = tab === undefined ? undefined : this.#open.get(tab)
    // Claude Code takes Escape at rest for something else.
    if (agent && !agent.isStopping && this.#doingOf(agent) !== "Rests" && this.#doingOf(agent) !== "Failed") void this.#interrupt(agent)
  }

  /** The work of an agent changed, which `list` says too. */
  workChanged(): void {
    this.#announce()
  }

  dispose(): void {
    this.#unwatch()
    for (const { silence } of this.#open.values()) clearTimeout(silence)
    this.#open.clear()
    this.#wake()
  }

  async #hand(agent: OpenAgent, words: string): Promise<SendOutcome> {
    const { console } = this.#deps
    const { tab } = agent
    const isGone = () => this.#open.get(tab) !== agent
    // An agent breaks a long line where it likes, so blanks say nothing.
    const letters = words.replace(/\s/g, "").length
    const stands = () => agent.state.line === "Text" && agent.state.letters === letters
    console.select(tab)
    console.hand(tab, agent.state.takesPaste ? pasted(words) : words)
    await this.#until(() => stands() || isGone(), TYPED_WITHIN_MS)
    await new Promise(resolve => setTimeout(resolve, BEFORE_ENTER_MS))
    if (isGone()) return "Gone"
    // The founder may have typed into the same line. Nothing is sent then that they didn't press.
    if (!stands()) return "NotStarted"
    agent.handed = letters
    const began = this.#until(() => agent.state.activity === "working" || agent.state.activity === "waiting", BEGUN_WITHIN_MS)
    console.hand(tab, ENTER)
    return await began ? "Sent" : isGone() ? "Gone" : "NotStarted"
  }

  async #interrupt(agent: OpenAgent): Promise<void> {
    const { console } = this.#deps
    const isGone = () => this.#open.get(agent.tab) !== agent
    const wasAsking = agent.state.activity === "waiting"
    const isAsking = () => agent.state.activity === "waiting"
    const isWorking = () => agent.state.activity === "working"
    agent.isStopping = true
    console.hand(agent.tab, ESCAPE)
    // Codex takes it for a no to its question, and goes on without what it asked for.
    if (wasAsking && await this.#until(() => !isAsking() || isGone(), STOPS_WITHIN_MS) && !isGone() && isWorking()) console.hand(agent.tab, ESCAPE)
    // Claude Code gives the words back as long as it had answered nothing. The founder never typed them.
    const isGivenBack = () => agent.state.line === "Text" && agent.state.letters === agent.handed
    const hasStopped = await this.#until(() => !isWorking() && !isAsking() || isGone(), STOPS_WITHIN_MS)
    if (hasStopped && await this.#until(() => isGivenBack() || isGone(), GIVES_BACK_WITHIN_MS) && !isGone()) {
      console.hand(agent.tab, CLEAR)
      await this.#until(() => !isGivenBack() || isGone(), GIVES_BACK_WITHIN_MS)
    }
    agent.handed = undefined
    agent.isStopping = false
    this.#announce()
  }

  #tabs(): AgentTab[] {
    return this.#deps.console.tabs.flatMap(({ id }, at) => {
      const agent = this.#open.get(id)
      if (!agent) return []
      const work = this.#deps.work.workOf(id)
      return [{
        id: agent.id, agent: TOOL_LABEL[agent.agent], number: at + 1, state: this.#stateOf(agent),
        hasUnsentText: !agent.isHanding && !agent.isStopping && agent.unsent.holdsText,
        worksOn: work && "projectId" in work ? work : null, worksOnLook: work && "lookId" in work ? work : null,
      }]
    })
  }

  #stateOf(agent: OpenAgent): AgentTab["state"] {
    // Until its line is its own again, nothing is handed to it.
    if (agent.isStopping) return "Working"
    switch (this.#doingOf(agent)) {
      case "Works": return "Working"
      case "Waits": return "Waiting"
      case "Rests":
      case "Failed": return "Ready"
      // It is still starting, unless it is one that never says anything.
      case "Unknown": return agent.state.speaks || !agent.isSilent ? "Working" : "Unknown"
    }
  }

  #doingOf({ tab, state: { activity } }: OpenAgent): TabStanding["does"] {
    if (this.#deps.console.asks(tab)) return "Waits"
    switch (activity) {
      case "working": return "Works"
      case "waiting": return "Waits"
      case "resting": return "Rests"
      case "failed": return "Failed"
      case null: return "Unknown"
    }
  }

  #find(id: string): OpenAgent | undefined {
    return [...this.#open.values()].find(agent => agent.id === id)
  }

  #heard(tab: string, state: AgentState): void {
    const agent = this.#open.get(tab)
    if (!agent) return
    if (state.activity === "working" && agent.state.activity !== "working") agent.unsent.began()
    agent.state = state
    agent.unsent.drawn(state.line)
    this.#wake()
    this.#announce()
  }

  #typed(tab: string, data: string): void {
    const agent = this.#open.get(tab)
    if (agent?.unsent.typed(data, agent.state.activity === "resting" || agent.state.activity === "failed")) agent.handed = undefined
    if (agent && data.includes(ENTER) && this.#doingOf(agent) === "Unknown") this.#deps.work.asked(tab)
    this.#announce()
  }

  /** Takes in which agents are open now. */
  #look(): void {
    const runs = new Map(this.#deps.console.tabs.flatMap(({ id, agent }) => agent ? [[id, agent] as const] : []))
    for (const [tab, { id, silence }] of this.#open) {
      if (runs.get(tab)?.run === id) continue
      clearTimeout(silence)
      this.#open.delete(tab)
      // A tab whose shell ended takes nothing any more, closed or not.
      const isThere = this.#deps.console.tabs.some(({ id, exitCode }) => id === tab && exitCode === undefined)
      this.#deps.work.left(tab, isThere ? "ProgramEnded" : "TabClosed")
    }
    for (const [tab, { tool, run }] of runs) if (!this.#open.has(tab)) this.#open.set(tab, this.#begun(tab, run, tool))
    this.#wake()
    this.#announce()
  }

  #begun(tab: string, id: string, tool: Agent): OpenAgent {
    const agent: OpenAgent = {
      tab, id, agent: tool, unsent: new UnsentText(), state: NOTHING_SAID, isSilent: false, isHanding: false, isStopping: false, handed: undefined,
      silence: setTimeout(() => {
        agent.isSilent = true
        this.#announce()
      }, SILENT_AFTER_MS),
    }
    return agent
  }

  /** Whether it became so in time. It is looked at again with everything the console tells. */
  async #until(isSo: () => boolean, withinMs: number): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const look = () => { if (isSo()) resolve(true) }
    const late = setTimeout(() => resolve(false), withinMs)
    this.#waiting.add(look)
    look()
    try {
      return await promise
    } finally {
      clearTimeout(late)
      this.#waiting.delete(look)
    }
  }

  #wake(): void {
    for (const look of [...this.#waiting]) look()
  }

  /** An agent at work draws all the time. The page hears only of what it would show. */
  #announce(): void {
    for (const agent of this.#open.values()) this.#deps.work.stands(agent.tab, { program: TOOL_LABEL[agent.agent], does: this.#doingOf(agent), isOffline: agent.state.isOffline, says: agent.state.says })
    const now = JSON.stringify([this.#tabs(), [...this.#chosen]])
    if (now === this.#told) return
    this.#told = now
    this.#deps.changed()
  }
}
