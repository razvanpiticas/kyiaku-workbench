import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "vitest"

import { run, runApart, start, windowsShell, type Command } from "./process.ts"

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

test("a program that says more than anybody keeps is known by its last words", async () => {
  const { stdout, stderr } = await run(node("for (let line = 0; line < 40_000; line += 1) console.log('x'.repeat(60)); console.log('the end'); console.error('err')"), new AbortController().signal)
  expect(stdout.length).toBeLessThanOrEqual(1024 * 1024)
  expect(stdout.endsWith("x\nthe end\n")).toBe(true)
  expect(stderr).toBe("err\n")
})

test("a program that gives way runs below the others", async () => {
  // Windows is told once the program runs, so it looks until it sees that.
  const script = "const { getPriority } = require('node:os'); const look = setInterval(() => { if (getPriority() > 0) { console.log(getPriority()); clearInterval(look) } }, 10)"
  const { stdout } = await run({ ...node(script), givesWay: true }, AbortSignal.timeout(20_000))
  expect(Number(stdout)).toBe(10)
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
  await expect.poll(() => readFile(file, "utf8").catch(() => "")).toMatch(/\d+/)
  const grandchild = Number(await readFile(file, "utf8"))
  expect(alive(grandchild)).toBe(true)
  controller.abort()
  await expect(running).rejects.toThrow()
  await expect.poll(() => alive(grandchild)).toBe(false)
  await rm(folder, { recursive: true, force: true })
})

test.each([{}, { endsWithUs: true }] as const)("a program left running in the background doesn't hold back the result: %o", async how => {
  const script = `
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
    child.unref()
    console.log(child.pid)`
  const { code, stdout } = await run({ ...node(script), ...how }, AbortSignal.timeout(50_000))
  expect(code).toBe(0)
  const background = Number(stdout)
  // It belongs to the member, so it keeps running.
  expect(alive(background)).toBe(true)
  process.kill(background)
})

test("a program that runs apart goes on after the one that started it ended", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-process-"))
  const file = join(folder, "log")
  await writeFile(join(folder, "apart.mjs"), `
    import { appendFileSync, existsSync } from "node:fs"
    appendFileSync("log", process.pid + " started\\n")
    while (!existsSync("go")) await new Promise(resolve => setTimeout(resolve, 20))
    appendFileSync("log", "done\\n")`)
  const module = JSON.stringify(new URL("./process.ts", import.meta.url).href)
  const parent = run(node(`import(${module}).then(({ runApart }) => runApart({ file: process.execPath, args: ["./apart.mjs"], env: process.env, cwd: ${JSON.stringify(folder)} }))
    setInterval(() => require("node:fs").existsSync(${JSON.stringify(file)}) && process.exit(), 20)`), AbortSignal.timeout(50_000))
  expect((await parent).code).toBe(0)
  expect(await readFile(file, "utf8")).toMatch(/^\d+ started\n$/)
  await writeFile(join(folder, "go"), "")
  await expect.poll(() => readFile(file, "utf8")).toContain("done")
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  await expect(runApart({ ...node(""), cwd: join(folder, "gone") })).rejects.toThrow()
})

test("a program that ends with this one doesn't outlive it, however it ended", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-process-"))
  await writeFile(join(folder, "bound.mjs"), `
    import { spawn } from "node:child_process"
    import { renameSync, writeFileSync } from "node:fs"
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
    writeFileSync("new", JSON.stringify([process.pid, child.pid]))
    renameSync("new", "pids")
    setInterval(() => {}, 1000)`)
  const module = JSON.stringify(new URL("./process.ts", import.meta.url).href)
  const parent = start(node(`import(${module}).then(({ run }) => run({ file: process.execPath, args: ["./bound.mjs"], env: process.env, cwd: ${JSON.stringify(folder)}, endsWithUs: true }, new AbortController().signal))`))
  await expect.poll(() => readFile(join(folder, "pids"), "utf8").catch(() => ""), { timeout: 30_000 }).not.toBe("")
  const [program = 0, child = 0] = JSON.parse(await readFile(join(folder, "pids"), "utf8")) as number[]
  expect(alive(program)).toBe(true)
  // Only this one process, as when the system runs out of memory.
  parent.kill("SIGKILL")
  await expect.poll(() => alive(program)).toBe(false)
  await expect.poll(() => alive(child)).toBe(false)
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

test("a missing program rejects", async () => {
  await expect(run({ ...node(""), file: "workbench-no-such-program" }, new AbortController().signal)).rejects.toThrow("ENOENT")
})

test.skipIf(process.platform !== "win32")("a Windows command shim gets every argument as it was", async () => {
  const script = join(tmpdir(), `workbench shim ${process.pid}.cmd`)
  await writeFile(script, "@ECHO off\r\nnode -e \"console.log(JSON.stringify(process.argv.slice(1)))\" -- %*\r\n")
  const args = ["plain", "with space", "C:\\it's\\here", "a='''//./pipe/x y'''", "[b, c]", "a&b|c>d<e^f!g(h)"]
  try {
    expect(JSON.parse((await run({ ...node(""), file: script, args }, AbortSignal.timeout(50_000))).stdout)).toEqual(args)
  } finally {
    await rm(script)
  }
})

test.each(["say \"x\"", "%PATH%", "line\nbreak", "ends with\\", ""])("an argument that cmd.exe would read itself is refused: %j", argument => {
  expect(() => windowsShell({ ...node(""), args: [argument] })).toThrow("Unsafe argument")
})
