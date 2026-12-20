import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { startProgram } from "./pty.ts"

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "workbench pty-")) })
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

/** Runs a script in a real pseudoterminal. Like the window, it answers the console host's first question. */
async function start(script: string) {
  await writeFile(join(folder, "program.mjs"), script)
  let text = ""
  let end: (code: number) => void = () => undefined
  const ended = new Promise<number>(resolve => { end = resolve })
  const command = { file: process.execPath, args: ["./program.mjs"], env: process.env, cwd: folder }
  const program = startProgram(command, { columns: 50, rows: 20 }, {
    output: data => {
      text += data
      if (data.includes("\x1b[c")) program.write("\x1b[?1;2c")
    },
    ended: end,
  })
  return { program, ended, text: () => text }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("a program gets a real terminal of the given size, and its exit code comes back", async () => {
  const { program, ended, text } = await start(`
    console.log([process.stdout.isTTY, process.stdout.columns, process.env.TERM].join(" "))
    process.stdin.once("data", data => { console.log("got " + data.toString().trim()); process.exit(5) })`)
  await expect.poll(text).toContain("true 50 xterm-256color")
  program.write("héllo\r")
  expect(await ended).toBe(5)
  expect(text()).toContain("got héllo")
})

test("closing the terminal ends the program and what it started", async () => {
  const { program, ended } = await start(`
    import { spawn } from "node:child_process"
    import { writeFileSync } from "node:fs"
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" })
    writeFileSync("pids", process.pid + " " + child.pid)
    setInterval(() => {}, 1000)`)
  const file = join(folder, "pids")
  await expect.poll(() => readFile(file, "utf8").catch(() => "")).toMatch(/\d+ \d+/)
  const pids = (await readFile(file, "utf8")).split(" ").map(Number)
  expect(pids.every(alive)).toBe(true)
  program.stop()
  program.stop()
  await ended
  await expect.poll(() => pids.some(alive)).toBe(false)
  // A resize that was already on its way finds nothing to resize.
  program.resize({ columns: 10, rows: 10 })
})

test.each([
  { end: "closes", script: "console.log('waiting'); setInterval(() => {}, 1000)", closes: true },
  { end: "ends by itself", script: "console.log('waiting'); process.stdin.once('data', () => process.exit(0))", closes: false },
])("a resize is no error at any moment while the terminal $end", async ({ script, closes }) => {
  const { program, ended, text } = await start(script)
  await expect.poll(text).toContain("waiting")
  if (closes) program.stop()
  else program.write("go\r")
  let over = false
  const end = ended.then(() => { over = true })
  for (let columns = 40; !over; columns = columns === 40 ? 41 : 40) {
    program.resize({ columns, rows: 10 })
    await new Promise(resolve => setImmediate(resolve))
  }
  await end
})

test("a program that left the terminal keeps running when it closes", async () => {
  const { program, ended } = await start(`
    import { spawn } from "node:child_process"
    import { writeFileSync } from "node:fs"
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore", windowsHide: true })
    writeFileSync("pids", process.pid + " " + child.pid)
    setInterval(() => {}, 1000)`)
  const file = join(folder, "pids")
  await expect.poll(() => readFile(file, "utf8").catch(() => "")).toMatch(/\d+ \d+/)
  const [agent = 0, left = 0] = (await readFile(file, "utf8")).split(" ").map(Number)
  try {
    program.stop()
    await ended
    await expect.poll(() => alive(agent)).toBe(false)
    expect(alive(left)).toBe(true)
  } finally {
    process.kill(left)
    await expect.poll(() => alive(left)).toBe(false)
  }
})

test("a program that ignores a closed terminal is ended anyway", async () => {
  const { program, ended, text } = await start("process.on('SIGHUP', () => {}); console.log('waiting'); setInterval(() => {}, 1000)")
  await expect.poll(text).toContain("waiting")
  program.stop()
  await ended
})
