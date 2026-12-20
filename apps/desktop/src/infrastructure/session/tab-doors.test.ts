import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { agentStartSchema, TAB_VARIABLE, type TypedAgent } from "@workbench/contracts"
import { receive, send } from "@workbench/helper/conversation"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { JoinedAgent, TabDoor } from "../../application/sessions.ts"
import { LocalTabDoors } from "./tab-doors.ts"

const COMMANDS = join(tmpdir(), "commands")
const TYPED: TypedAgent = { agent: "codex", pid: 5, folder: "/work", args: ["say it"], line: "\"say it\"", env: { PATH: [COMMANDS, "/bin"].join(delimiter), [TAB_VARIABLE]: "here", HOME: "/home" } }

let folder: string
let door: TabDoor
const joined = vi.fn<(typed: TypedAgent, left: AbortSignal) => Promise<JoinedAgent | undefined>>()
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-door-"))
  joined.mockReset().mockResolvedValue({ file: "/bin/codex", connection: { args: ["-c", "a=1"], env: { WORKBENCH_SESSION: "secret" } } })
  door = await new LocalTabDoors({ folder, commands: COMMANDS, program: { file: "/workbench", args: ["/source"] } }).open(crypto.randomUUID(), joined)
})
afterEach(async () => {
  await door.close()
  await rm(folder, { recursive: true, force: true })
})

async function ask(words: unknown): Promise<unknown> {
  const socket = connect(door.variables[TAB_VARIABLE] ?? "")
  await once(socket, "connect")
  const next = receive(socket, 100_000)
  await send(socket, words)
  return next()
}

test("a typed agent is found without Workbench's own commands, and starts without the way to its tab", async () => {
  const start = agentStartSchema.parse(await ask(TYPED))
  expect(joined.mock.calls[0]?.[0]).toMatchObject({ agent: "codex", pid: 5, env: { PATH: "/bin", HOME: "/home" } })
  expect(start).toMatchObject({ file: "/bin/codex", env: { PATH: "/bin", [TAB_VARIABLE]: null, WORKBENCH_COMMANDS: null, WORKBENCH_SESSION: "secret" } })
  expect(start.args).toEqual(process.platform === "win32" ? "-c a=1 \"say it\"" : ["-c", "a=1", "say it"])
  expect(JSON.stringify(door.variables)).not.toContain("secret")
})

test("one that can't be connected starts as it was typed, and says so", async () => {
  joined.mockResolvedValue({ file: "/bin/codex", problem: "Another agent already works in this tab." })
  const start = agentStartSchema.parse(await ask(TYPED))
  expect(start.args).toEqual(process.platform === "win32" ? "\"say it\"" : ["say it"])
  expect(start.notice).toBe("Another agent already works in this tab. It runs without Workbench's tools, with the connections of its own profile.")
  joined.mockResolvedValue(undefined)
  expect(await ask(TYPED)).not.toHaveProperty("file")
})

test("words that don't fit, a failure and a closed tab get no answer", async () => {
  await expect(ask({ ...TYPED, agent: "bash" })).rejects.toThrow("ended early")
  expect(joined).not.toHaveBeenCalled()
  joined.mockRejectedValueOnce(new Error("no"))
  await expect(ask(TYPED)).rejects.toThrow("ended early")
  joined.mockImplementationOnce((_typed, left) => new Promise((_resolve, reject) => { left.addEventListener("abort", () => reject(new Error("left"))) }))
  const waiting = expect(ask(TYPED)).rejects.toThrow("ended early")
  await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2))
  await door.close()
  await waiting
})
