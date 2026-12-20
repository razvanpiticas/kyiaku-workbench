import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "@playwright/test"

const PROGRAM = "/opt/Workbench/workbench"
const PORT = 9333

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let data: string
test.beforeEach(async () => { data = await mkdtemp(join(tmpdir(), "released-")) })
test.afterEach(() => rm(data, { recursive: true, force: true }))

/** Starts the released build and looks all the time for a way in. It is stopped after a while if it doesn't end by itself. */
async function open(args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<{ code: number | null, wayIn: boolean, said: string }> {
  const child = spawn(PROGRAM, [`--user-data-dir=${data}`, ...args], { env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] })
  let said = ""
  let wayIn = false
  for (const output of [child.stdout, child.stderr]) output?.on("data", (chunk: Buffer) => { said += chunk.toString("utf8") })
  // The pipe answers a question only when Chromium listens on it.
  const [questions, answers] = [child.stdio[3], child.stdio[4]]
  if (!questions || !("write" in questions)) throw new Error("No pipe")
  questions.on("error", () => undefined)
  questions.write("{\"id\":1,\"method\":\"Browser.getVersion\"}\0")
  answers?.on("data", () => { wayIn = true })
  const ended = once(child, "close")
  const until = Date.now() + 10_000
  while (child.exitCode === null && Date.now() < until) {
    if (await fetch(`http://127.0.0.1:${PORT}/json/version`).then(() => true, () => false)) wayIn = true
    if (existsSync(join(data, "DevToolsActivePort"))) wayIn = true
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  const code = child.exitCode
  if (code === null && child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
  await ended
  return { code, wayIn, said }
}

for (const { name, args } of [
  { name: "a port", args: [`--remote-debugging-port=${PORT}`] },
  { name: "any free port", args: ["--remote-debugging-port=0"] },
  { name: "a port with one dash", args: [`-remote-debugging-port=${PORT}`] },
  { name: "a pipe", args: ["--remote-debugging-pipe"] },
  { name: "a port for the helper", args: ["--helper", "run", `--remote-debugging-port=${PORT}`] },
  { name: "a port after a hand-over or a restart", args: ["--installed-program=/opt/Workbench/elsewhere", `--remote-debugging-port=${PORT}`] },
]) {
  test(`a released Workbench ends before it opens ${name} to another program`, async () => {
    const { code, wayIn, said } = await open(args)
    expect({ code, wayIn }).toEqual({ code: 1, wayIn: false })
    expect(said).toContain("would let another program act in your place")
    expect(existsSync(join(data, "settings.json"))).toBe(false)
  })
}

test("a released Workbench starts without those switches, and listens to nobody", async () => {
  // Node's own variables and switches are turned off in the program itself.
  const { code, wayIn, said } = await open(["--inspect=9333"], { NODE_OPTIONS: "--inspect=9333", ELECTRON_RUN_AS_NODE: "1" })
  expect({ code, wayIn }).toEqual({ code: null, wayIn: false })
  expect(said).not.toContain("Debugger listening")
})
