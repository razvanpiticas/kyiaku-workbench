import type { AgentState, Result, Session } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { Console, ConsoleWatcher } from "./agent-tabs-ports.ts"
import { AgentTabs } from "./agent-tabs.ts"
import { AgentWork } from "./agent-work.ts"

const PROJECT = "0199f0d0-0000-7000-8000-0000000000a1"
const VIDEO = { projectId: PROJECT }
const RUN = "0199f0d0-0000-7000-8000-0000000000b1"
const WORDS = "Make the first cut of my video “My video” in Benevox."
const SHELL = { id: "bash", label: "bash", connects: true }
const AT_REST: AgentState = { activity: "resting", says: null, isOffline: false, speaks: true, line: "Empty", letters: 0, takesPaste: true }

let tabs: Session[]
let watcher: ConsoleWatcher
let asking: string | undefined
/** Everything that Workbench typed, and which tab it brought to the front. */
let done: string[]
/** Reads what Workbench typed, as an agent does. */
let types: (tab: string, data: string) => void
let work: AgentWork
const reports = { standing: vi.fn(), lost: vi.fn() }
let agents: AgentTabs
const changed = vi.fn()

const console: Console = {
  get tabs() { return tabs },
  asks: tab => tab === asking,
  open: (tool): Promise<Result<Session>> => {
    const session: Session = { id: "new", shell: SHELL, folder: "/work" }
    if (tool === "codex") return Promise.resolve({ ok: false, error: { code: "denied", reason: "Codex is signed out.", recovery: "signIn" } })
    tabs.push(session)
    return Promise.resolve({ ok: true, value: session })
  },
  select: tab => done.push(`select ${tab}`),
  hand: (tab, data) => {
    done.push(data)
    types(tab, data)
  },
  watch: given => {
    watcher = given
    return () => undefined
  },
}

/** An agent begins in a tab. */
function begin(tab: string, tool: "claude-code" | "codex" = "claude-code"): void {
  const session: Session = { id: tab, shell: SHELL, folder: "/work", agent: { tool, run: `run of ${tab}` } }
  tabs = tabs.some(({ id }) => id === tab) ? tabs.map(other => other.id === tab ? session : other) : [...tabs, session]
  watcher.changed()
}
const tell = (tab: string, state: Partial<AgentState> = {}) => watcher.told(tab, { ...AT_REST, ...state })
const first = () => agents.list(VIDEO).tabs[0]

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  tabs = []
  done = []
  asking = undefined
  types = () => undefined
  work = new AgentWork({ reports, pages: { isOpen: () => false, wasLeftSince: () => false, leadsTo: () => "Elsewhere" }, changed: () => undefined })
  agents = new AgentTabs({ console, work, changed })
})
afterEach(() => {
  agents.dispose()
  work.dispose()
  vi.useRealTimers()
})

test("a tab says whether its agent is free, and one that never says anything is known after ten seconds", () => {
  tabs = [{ id: "shell", shell: SHELL, folder: "/work" }]
  begin("one")
  expect(first()).toEqual({ id: "run of one", agent: "Claude Code", number: 2, state: "Working", hasUnsentText: false, worksOn: null, worksOnLook: null })
  for (const [activity, state] of [["working", "Working"], ["waiting", "Waiting"], ["resting", "Ready"], ["failed", "Ready"]] as const) {
    tell("one", { activity })
    expect(first()?.state).toBe(state)
  }
  asking = "one"
  watcher.changed()
  expect(first()?.state).toBe("Waiting")

  begin("old")
  begin("starting")
  tell("starting", { activity: null })
  vi.advanceTimersByTime(9_999)
  expect(agents.list(VIDEO).tabs.map(({ state }) => state)).toEqual(["Waiting", "Working", "Working"])
  changed.mockReset()
  vi.advanceTimersByTime(1)
  expect(agents.list(VIDEO).tabs.map(({ state }) => state)).toEqual(["Waiting", "Unknown", "Working"])
  expect(changed).toHaveBeenCalledOnce()
})

test("a line with text is told, and where it can't be read the member's keys count until the agent begins or Ctrl+C clears it", () => {
  begin("one")
  tell("one", { line: "Text", letters: 5 })
  expect(first()?.hasUnsentText).toBe(true)
  tell("one")
  watcher.typed("one", "cut")
  expect(first()?.hasUnsentText).toBe(false)

  const unread = { line: "Unread" } as const
  tell("one", { activity: "working" })
  tell("one", unread)
  expect(first()?.hasUnsentText).toBe(false)
  // Arrows, the mouse, the window's focus and the terminal's own answers type nothing.
  for (const keys of ["\x1b[A", "\x1bOB", "\x1b[<35;10;4M", "\x1b[I", "\x1b]7501;?:states=idle\x1b\\", "\x7f", "\r"]) watcher.typed("one", keys)
  expect(first()?.hasUnsentText).toBe(false)
  for (const keys of ["c", "\x1b[200~cut my video\x1b[201~"]) {
    watcher.typed("one", keys)
    expect(first()?.hasUnsentText).toBe(true)
    watcher.typed("one", "\x03")
    expect(first()?.hasUnsentText).toBe(false)
  }
  watcher.typed("one", "c")
  tell("one", { ...unread, activity: "working" })
  expect(first()?.hasUnsentText).toBe(false)
  watcher.typed("one", "later")
  watcher.typed("one", "\x03")
  tell("one", unread)
  expect(first()?.hasUnsentText).toBe(true)
})

test("a project gets the tab that worked on it last or was chosen since, else one that was chosen before, else the only one", () => {
  expect(agents.list(VIDEO)).toEqual({ tabs: [], tabId: null })
  begin("one")
  expect(agents.list(VIDEO).tabId).toBe("run of one")
  begin("two", "codex")
  expect(agents.list(VIDEO).tabId).toBeNull()
  agents.choose(VIDEO, "run of two")
  expect(agents.list(VIDEO).tabId).toBe("run of two")
  expect(agents.list({ projectId: "another project" }).tabId).toBeNull()

  work.heard("one", { tool: "start_run", request: { editProjectId: PROJECT }, isRefused: false, answer: { id: RUN, editProject: { id: PROJECT } } })
  expect(agents.list(VIDEO)).toMatchObject({ tabId: "run of one", tabs: [{ worksOn: { projectId: PROJECT, runId: RUN } }, { worksOn: null }] })
  work.heard("one", { tool: "end_run", request: { runId: RUN }, isRefused: false, answer: {} })
  expect(agents.list(VIDEO)).toMatchObject({ tabId: "run of one", tabs: [{ worksOn: null }, {}] })
  // The founder wants another one now: the first has used up its plan. The page hears that the answer is another one.
  changed.mockReset()
  agents.choose(VIDEO, "run of two")
  expect(agents.list(VIDEO).tabId).toBe("run of two")
  expect(changed).toHaveBeenCalledOnce()
  agents.choose(VIDEO, "run of one")
  agents.choose(VIDEO, "run of two")
  work.heard("one", { tool: "start_run", request: { editProjectId: PROJECT }, isRefused: false, answer: { id: RUN, editProject: { id: PROJECT } } })
  expect(agents.list(VIDEO).tabId).toBe("run of one")
  // Its agent ends. Another one in the same tab never worked on it.
  tabs = tabs.map(tab => tab.id === "one" ? { ...tab, agent: { tool: "claude-code", run: "another run" } } : tab)
  watcher.changed()
  expect(agents.list(VIDEO).tabId).toBe("run of two")
})

test("the looks have their own tab, whichever of them was worked on last", () => {
  const [looks, look] = [{ page: "Looks" }, "0199f0d0-0000-7000-8000-0000000000d1"] as const
  begin("one")
  begin("two", "codex")
  agents.choose(VIDEO, "run of one")
  agents.choose(looks, "run of two")
  expect([agents.list(VIDEO).tabId, agents.list(looks).tabId]).toEqual(["run of one", "run of two"])
  changed.mockReset()
  work.heard("one", { tool: "start_run", request: { operationCode: "brand-kit" }, isRefused: false, answer: { id: RUN, editProject: null, look: { id: look } } })
  agents.workChanged()
  expect(changed).toHaveBeenCalledOnce()
  expect(agents.list(looks)).toMatchObject({ tabId: "run of one", tabs: [{ worksOn: null, worksOnLook: { lookId: look, runId: RUN } }, { worksOn: null, worksOnLook: null }] })
  // Stopped from the page, its tab gets the key that stops it.
  tell("one", { activity: "working" })
  done = []
  agents.stop(RUN)
  expect(done).toEqual(["\x1b"])
  expect(agents.list(looks).tabs[0]?.worksOnLook).toBeNull()
})

test("the words are pasted into the tab, and Enter follows only once every letter of them stood there for a moment", async () => {
  begin("one")
  tell("one")
  const letters = WORDS.replace(/\s/g, "").length
  const sent = agents.send("run of one", WORDS)
  expect(done).toEqual(["select one", `\x1b[200~${WORDS}\x1b[201~`])
  expect(await agents.send("run of one", WORDS)).toBe("Busy")
  // Codex may show them in two pieces.
  tell("one", { line: "Text", letters: 20 })
  await vi.advanceTimersByTimeAsync(1000)
  expect(first()?.hasUnsentText).toBe(false)
  tell("one", { line: "Text", letters })
  await vi.advanceTimersByTimeAsync(199)
  expect(done).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(done.at(-1)).toBe("\r")
  tell("one", { activity: "working" })
  expect(await sent).toBe("Sent")
})

test("a program that asked for no pasted text gets the words as they are, and nothing is sent that the member changed", async () => {
  begin("one")
  tell("one", { takesPaste: false })
  const letters = WORDS.replace(/\s/g, "").length
  types = () => tell("one", { line: "Text", letters, takesPaste: false })
  const sent = agents.send("run of one", WORDS)
  await vi.advanceTimersByTimeAsync(100)
  tell("one", { line: "Text", letters: letters + 1 })
  await vi.advanceTimersByTimeAsync(100)
  expect(await sent).toBe("NotStarted")
  expect(done).toEqual(["select one", WORDS])
})

test("a request that can't be handed over says why, and leaves the tab alone when it wasn't free", async () => {
  begin("one")
  expect(await agents.send("of a tab that was closed", WORDS)).toBe("Gone")
  for (const [state, outcome] of [[{ activity: "working" }, "Busy"], [{ activity: "waiting" }, "Busy"], [{ line: "Text", letters: 3 }, "UnsentText"]] as const) {
    tell("one", state)
    expect(await agents.send("run of one", WORDS)).toBe(outcome)
  }
  expect(done).toEqual([])

  // The words never come to stand there.
  tell("one")
  const lost = agents.send("run of one", WORDS)
  await vi.advanceTimersByTimeAsync(10_200)
  expect(await lost).toBe("NotStarted")
  // They stand there, and the agent doesn't begin.
  types = (_tab, data) => { if (data !== "\r") tell("one", { line: "Text", letters: WORDS.replace(/\s/g, "").length }) }
  const ignored = agents.send("run of one", WORDS)
  await vi.advanceTimersByTimeAsync(5_200)
  expect(await ignored).toBe("NotStarted")
  expect(first()?.hasUnsentText).toBe(true)
  // The tab is closed meanwhile.
  tell("one")
  const closed = agents.send("run of one", WORDS)
  tabs = []
  watcher.changed()
  await vi.advanceTimersByTimeAsync(200)
  expect(await closed).toBe("Gone")
})

/** The agent of the first tab works on the project. */
function works(state: Partial<AgentState> = { activity: "working" }, tool?: "codex"): void {
  begin("one", tool)
  tell("one", state)
  work.heard("one", { tool: "start_run", request: {}, isRefused: false, answer: { id: RUN, editProject: { id: PROJECT } } })
}

test("Stop types Escape once, and once more only where the agent went on after its question", async () => {
  works()
  agents.stop(RUN)
  tell("one", { activity: "working", letters: 1 })
  tell("one")
  await vi.advanceTimersByTimeAsync(5000)
  expect(done).toEqual(["\x1b"])
  expect(first()?.worksOn).toBeNull()
  agents.stop(RUN)
  expect(done).toEqual(["\x1b"])

  done = []
  tabs = []
  watcher.changed()
  works({ activity: "waiting" }, "codex")
  agents.stop(RUN)
  await vi.advanceTimersByTimeAsync(66)
  expect(done).toEqual(["\x1b"])
  tell("one", { activity: "working" })
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toEqual(["\x1b", "\x1b"])
})

test("the words that Workbench handed over go away when Stop brings them back, and never what the founder typed", async () => {
  const letters = WORDS.replace(/\s/g, "").length
  for (const typed of [false, true]) {
    done = []
    tabs = []
    watcher.changed()
    begin("one")
    tell("one")
    const sent = agents.send("run of one", WORDS)
    tell("one", { line: "Text", letters })
    await vi.advanceTimersByTimeAsync(200)
    works()
    expect(await sent).toBe("Sent")
    if (typed) watcher.typed("one", "x")
    agents.stop(RUN)
    tell("one", { line: "Text", letters })
    await vi.advanceTimersByTimeAsync(5000)
    expect(done.slice(3)).toEqual(typed ? ["\x1b"] : ["\x1b", "\x15"])
  }
})

test("a tab that is closed is told apart from a program that ended in it", () => {
  works()
  tabs = tabs.map(({ agent: _agent, ...shell }) => shell)
  watcher.changed()
  works()
  tabs = []
  watcher.changed()
  works()
  // The shell ended first, as it does while the tab is being closed.
  tabs = tabs.map(({ agent: _agent, ...shell }) => ({ ...shell, exitCode: -1 }))
  watcher.changed()
  expect(reports.lost.mock.calls.map(([, reason]) => reason as unknown)).toEqual(["ProgramEnded", "TabClosed", "TabClosed"])
})

test("an agent that the page starts is the project's own from then on, and a refusal is the console's sentence", async () => {
  begin("one", "codex")
  begin("two")
  expect(await agents.start(VIDEO, "Codex")).toEqual({ tabId: null, refusal: "Codex is signed out." })
  const started = agents.start(VIDEO, "Claude Code")
  await vi.advanceTimersByTimeAsync(1000)
  begin("new")
  expect(await started).toEqual({ tabId: "run of new", refusal: null })
  expect(agents.list(VIDEO).tabId).toBe("run of new")

  tabs = []
  watcher.changed()
  const silent = agents.start(VIDEO, "Claude Code")
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await silent).toEqual({ tabId: null, refusal: "Claude Code didn't start. Its tab says why." })
})
