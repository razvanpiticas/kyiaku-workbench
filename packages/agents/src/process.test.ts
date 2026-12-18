import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "vitest"

import { run, type Command } from "./process.ts"

const node = (script: string): Command => ({ file: process.execPath, args: ["-e", script], env: process.env, cwd: tmpdir() })
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("returns the program's output and exit code", async () => {
  const result = await run(node("console.log('out'); console.error('err'); process.exitCode = 3"), new AbortController().signal)
  expect(result).toMatchObject({ code: 3, stdout: "out\n", stderr: "err\n" })
})

test("cancelling stops the whole tree it started", async () => {
  const controller = new AbortController()
  const script = `
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
    require("node:fs").writeFileSync(process.env.PID_FILE, String(child.pid))
    setInterval(() => {}, 1000)`
  const folder = await mkdtemp(join(tmpdir(), "workbench-process-"))
  const file = join(folder, "pid")
  const running = run({ ...node(script), env: { ...process.env, PID_FILE: file } }, controller.signal)
  await expect.poll(() => readFile(file, "utf8").catch(() => ""), { timeout: 5000 }).toMatch(/\d+/)
  const grandchild = Number(await readFile(file, "utf8"))
  expect(alive(grandchild)).toBe(true)
  controller.abort()
  await expect(running).rejects.toThrow()
  await expect.poll(() => alive(grandchild)).toBe(false)
  await rm(folder, { recursive: true, force: true })
})

test("a program left running in the background doesn't hold back the result", async () => {
  const script = `
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
    child.unref()
    console.log(child.pid)`
  const { code, stdout } = await run(node(script), AbortSignal.timeout(10_000))
  expect(code).toBe(0)
  const background = Number(stdout)
  // It belongs to the member, so it keeps running.
  expect(alive(background)).toBe(true)
  process.kill(background)
})

test("a missing program rejects", async () => {
  await expect(run({ ...node(""), file: "workbench-no-such-program" }, new AbortController().signal)).rejects.toThrow("ENOENT")
})
