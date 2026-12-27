import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"

import { expect, test } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import { Model } from "../fixtures/model.ts"
import { AgentTerminal, type RecordedScreen } from "./agent-terminal.ts"
import { REAL, settle } from "./real-agents.ts"

/** What the agents do with what Workbench types for the member, and what their screens and their own words say. No window. */
const AGENTS = [{ command: "claude", name: "Claude Code" }, { command: "codex", name: "Codex" }] as const
type Agent = (typeof AGENTS)[number]
test.skip(REAL.claude === undefined || REAL.codex === undefined, "Name copies in WORKBENCH_REAL_CLAUDE and WORKBENCH_REAL_CODEX")

const REQUEST = "Make the first cut of my video “A week of videos in one sitting” in Benevox."
/** The longest line that a page may hand over. */
const LONGEST = 500
const TIMES = 10
/** How long the founder may wait for the agent to begin, or to stop. */
const SOON_MS = 2000
/** Codex counts keys that come closer together as a paste. */
const BETWEEN_KEYS_MS = 150
const ESCAPE = "\x1b"
/** Takes away what stands in the line. A second Ctrl+C soon after the first would end the agent. */
const CLEAR = "\x15"
/** As long as one answer of a tool may wait for the project. Claude Code moves a call of two minutes to the background. */
const CLOSED_MS = 90_000
const SERVER = join(import.meta.dirname, "..", "fixtures", "waiting-tools.mjs")

let model: Model
const running = new Set<AgentTerminal>()
test.beforeEach(async () => { model = await Model.start() })
test.afterEach(async () => {
  await Promise.all([...running].map(terminal => terminal.stop()))
  running.clear()
  model.stop()
})

interface Tools {
  readonly waitMs: number
  /** How often the project is closed when the agent looks. */
  readonly closed: number
}

/** How each agent is told of the tool server that stands in for Workbench's. */
async function serverArguments({ command }: Agent, computer: Computer, events: string, { waitMs, closed }: Tools): Promise<string[]> {
  const args = [SERVER, events, String(waitMs), String(closed)].map(arg => arg.replaceAll("\\", "/"))
  const program = process.execPath.replaceAll("\\", "/")
  if (command === "claude") {
    const servers = join(computer.home, "servers.json")
    await writeFile(servers, JSON.stringify({ mcpServers: { workbench: { type: "stdio", command: program, args } } }))
    return ["--mcp-config", servers]
  }
  const settings = [`command='''${program}'''`, `args=[${args.map(arg => `'''${arg}'''`).join()}]`, "tool_timeout_sec=1560"]
  return ["--no-daemon", ...settings.flatMap(setting => ["-c", `mcp_servers.workbench.${setting}`])]
}

/** Starts a real agent and waits until it is free and knows its tools. */
async function open(agent: Agent, computer: Computer, { tools = { waitMs: 0, closed: 0 }, env = {} }: { tools?: Tools, env?: Record<string, string> } = {}) {
  const folder = await computer.folder("one")
  const events = join(computer.home, `${agent.command}.events`)
  await writeFile(events, "")
  const settled = await settle(computer, model, [folder], { permissions: { defaultMode: "default", allow: ["mcp__workbench__look_at_moments"] } })
  const terminal = new AgentTerminal(REAL[agent.command] ?? "", await serverArguments(agent, computer, events, tools), { cwd: folder, env: { ...computer.env, ...settled, ...env } })
  running.add(terminal)
  const happened = async () => (await readFile(events, "utf8")).split("\n").filter(Boolean)
  await expect(async () => {
    // Claude Code offers its auto mode once for each profile. Escape keeps what the settings say.
    if (terminal.text.includes("auto mode")) terminal.type(ESCAPE)
    expect([terminal.activity, terminal.line.holds]).toEqual(["resting", "Empty"])
    expect(await happened()).toContain("listed")
  }).toPass({ intervals: [500] })
  return { terminal, happened }
}

for (const agent of AGENTS) {
  test(`${agent.name} takes a line that Workbench types, whole and at once, ten times in a row`, async ({ computer }) => {
    const { terminal } = await open(agent, computer)
    for (let time = 1; time <= TIMES; time += 1) {
      const words = time % 2 ? `${REQUEST} ${time}` : `${time} ${REQUEST} `.repeat(7).slice(0, LONGEST - 1) + "."
      await terminal.hand(words)
      await terminal.until("working", SOON_MS)
      await expect.poll(() => [...model.heard]).toContain(words)
      await terminal.free()
    }
  })

  test(`${agent.name}'s line is read as the member sees it`, async ({ computer }) => {
    const { terminal } = await open(agent, computer, { env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" } })
    const seen: RecordedScreen[] = []
    const reads = async (name: string, line: Partial<RecordedScreen["line"]>) => {
      await expect.poll(() => terminal.line, name).toMatchObject(line)
      seen.push(terminal.record(name))
    }
    const press = async (...keys: string[]) => {
      for (const key of keys) {
        terminal.type(key)
        await pause(BETWEEN_KEYS_MS)
      }
    }
    await reads("nothing", { holds: "Empty", letters: 0 })
    await press("c", "u", "t", " ", "m", "y")
    await reads("typed", { holds: "Text", letters: 5 })
    await press("\x1b[H")
    await reads("the cursor on the first letter", { holds: "Text", letters: 5 })
    await press("\x1b[F", ..."123456".replace(/./g, "\x7f"))
    await reads("deleted again", { holds: "Empty", letters: 0 })
    await press("c", "\x1b[D")
    await reads("the cursor on the only letter", { holds: "Text", letters: 1 })
    await press("\x1b[F", "\x7f")
    await reads("deleted", { holds: "Empty" })
    // Claude Code folds a paste of several lines, and Codex on Windows takes no key for a new line.
    if (agent.command === "claude") await press("one", "\\\r", "two", "\\\r", "three", "\\\r", "four", "\\\r", "five")
    else terminal.paste("one\ntwo\nthree\nfour\nfive")
    await reads("five lines", { holds: "Text", letters: 19 })
    await press("\x03")
    await reads("cleared", { holds: "Empty" })
    terminal.paste(Array.from({ length: 40 }, (_, line) => `line ${line} of a long paste that goes on`).join("\n"))
    await expect.poll(() => terminal.text).toMatch(/\[Pasted /)
    await reads("a folded paste", { holds: "Text" })
    await press(CLEAR)
    await reads("cleared of it", { holds: "Empty" })
    // Claude Code suggests what to say next once a conversation goes on.
    for (const words of ["go on", "go on again"]) {
      await terminal.hand(words)
      await terminal.until("working")
      await terminal.free()
    }
    await expect.poll(() => terminal.text).toContain(agent.command === "claude" ? "make the second cut" : "Ask Codex to do anything")
    await reads("a grey suggestion", { holds: "Empty", letters: 0 })
    await press("!")
    await reads("a command of the shell", { holds: "Unread" })
    await mkdir("artifacts/input-lines", { recursive: true })
    await writeFile(`artifacts/input-lines/${agent.command}-${process.platform}.json`, `${JSON.stringify(seen, undefined, 2)}\n`)
  })

  test(`Escape ends the work of ${agent.name} within two seconds, and it takes a new request`, async ({ computer }) => {
    const { terminal, happened } = await open(agent, computer, { tools: { waitMs: 600_000, closed: 1 } })
    const thinks = model.hold()
    await terminal.hand(REQUEST)
    await terminal.until("working", SOON_MS)
    await expect.poll(() => [...model.heard]).toContain(REQUEST)
    terminal.type(ESCAPE)
    await terminal.until("resting", SOON_MS)
    // Claude Code gives the words back as long as nothing was answered.
    await expect.poll(() => terminal.line).toEqual(agent.command === "claude" ? { holds: "Text", letters: REQUEST.replace(/\s/g, "").length } : { holds: "Empty", letters: 0 })
    if (agent.command === "claude") terminal.type(CLEAR)
    await terminal.free()
    thinks()

    await terminal.hand("call workbench look_at_moments")
    await expect.poll(happened).toContain("called look_at_moments")
    terminal.type(ESCAPE)
    await terminal.until("resting", SOON_MS)
    await terminal.free()

    await terminal.hand("call workbench change")
    await terminal.until("waiting")
    const goesOn = model.hold()
    terminal.type(ESCAPE)
    // For Codex this is a no to the question alone, and its work goes on.
    if (agent.command === "codex") {
      await terminal.until("working", SOON_MS)
      terminal.type(ESCAPE)
    }
    await terminal.until("resting", SOON_MS)
    goesOn()
    await terminal.free()

    await terminal.hand(REQUEST)
    await terminal.until("working", SOON_MS)
    await terminal.free()
    expect(await happened()).not.toContain("called change")
  })
}

test("A used-up plan is told apart from an end, by each agent in its own way", async ({ computer }) => {
  const reset = String(Math.floor(Date.now() / 1000) + 3 * 3600)
  const refusals = {
    claude: {
      status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } },
      headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset, "anthropic-ratelimit-unified-representative-claim": "five_hour" },
    },
    codex: { status: 429, body: { error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", resets_at: Number(reset) } } },
  }
  for (const agent of AGENTS) {
    model.refusal = undefined
    // Only a subscription has such a limit.
    const { terminal } = await open(agent, computer, { env: { ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "untried" } })
    model.refusal = refusals[agent.command]
    await terminal.hand(REQUEST)
    await expect.poll(() => terminal.said.at(-1)).toContain("state=error")
    const [, message = ""] = /msg=([^:]+)/.exec(terminal.said.at(-1) ?? "") ?? []
    if (agent.command === "claude") expect(Buffer.from(message, "base64").toString()).toMatch(/^You've hit your 5-hour limit · resets \d+(:\d+)?[ap]m/)
    else {
      expect(message).toBe("")
      expect(terminal.text).toMatch(/■ You’ve hit your usage limit[\s\S]+try again at \d+:\d+ [AP]M/)
    }
    await terminal.free()
  }
})

test("Both agents stay at work while a tool waits 90 seconds for the project, and call it again by themselves", async ({ computer }) => {
  await Promise.all(AGENTS.map(async agent => {
    const { terminal, happened } = await open(agent, computer, { tools: { waitMs: CLOSED_MS, closed: 1 } })
    await terminal.hand("call workbench look_at_moments")
    await terminal.until("working", SOON_MS)
    await terminal.until("resting", 2 * CLOSED_MS)
    expect((await happened()).filter(event => event === "called look_at_moments")).toHaveLength(2)
  }))
})
