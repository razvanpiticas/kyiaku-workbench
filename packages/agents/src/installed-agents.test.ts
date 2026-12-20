import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { AgentHost } from "./host.ts"
import { InstalledAgents } from "./installed-agents.ts"

let folder: string
let program: string
let agents: InstalledAgents
const signal = () => new AbortController().signal
const away = () => rename(program, `${program}.old`)
const back = () => rename(`${program}.old`, program)

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "installed-"))
  const bin = join(folder, "bin")
  await mkdir(bin)
  program = join(bin, process.platform === "win32" ? "claude.exe" : "claude")
  await writeFile(program, "", { mode: 0o755 })
  const host: Pick<AgentHost, "environment" | "neutralFolder"> = {
    environment: () => Promise.resolve({ PATH: bin, HOME: folder, USERPROFILE: folder, PATHEXT: ".EXE" }),
    neutralFolder: folder,
  }
  agents = new InstalledAgents(host as AgentHost)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** An update that has the program away until the test ends it. */
async function updating() {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const update = agents.update("claude-code", async () => {
    await promise
    await back()
  })
  await away()
  return async () => {
    resolve(undefined)
    await update
  }
}

test("a missing agent is missing at once when nothing updates it", async () => {
  await away()
  expect(await agents.find("claude-code", signal())).toBeUndefined()
  const ask = vi.fn().mockRejectedValue(new Error("gone"))
  await expect(agents.read("claude-code", signal(), ask)).rejects.toThrow("gone")
  expect(ask).toHaveBeenCalledOnce()
})

test("whoever looks for an agent during its update waits for it, and can stop waiting", async () => {
  const end = await updating()
  const leaving = new AbortController()
  const left = agents.find("claude-code", leaving.signal)
  const found = agents.find("claude-code", signal())
  leaving.abort(new Error("left"))
  await expect(left).rejects.toThrow("left")
  await end()
  expect(await found).toMatchObject({ file: program })
})

test.each([
  { gives: "a wrong answer", first: () => Promise.resolve("not connected") },
  { gives: "an error", first: () => Promise.reject(new Error("ENOENT")) },
])("an agent that went away while it was asked, and so gave $gives, is asked again", async ({ first }) => {
  let end: (() => Promise<void>) | undefined
  const ask = vi.fn<() => Promise<string>>().mockResolvedValue("connected").mockImplementationOnce(async () => {
    end = await updating()
    return first()
  })
  const reading = agents.read("claude-code", signal(), ask)
  await vi.waitFor(() => { if (!end) throw new Error("Not yet") })
  expect(ask).toHaveBeenCalledOnce()
  await end?.()
  expect(await reading).toBe("connected")
  expect(ask).toHaveBeenCalledTimes(2)
})

test("an answer counts at once while an update still leaves the program in place", async () => {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const update = agents.update("claude-code", () => promise)
  // One update at a time.
  expect(agents.update("claude-code", () => Promise.reject(new Error("twice")))).toBe(update)
  const ask = vi.fn().mockResolvedValue("connected")
  expect(await agents.read("claude-code", signal(), ask)).toBe("connected")
  expect(ask).toHaveBeenCalledOnce()
  resolve(undefined)
  await update
})
