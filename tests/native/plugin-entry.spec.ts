import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, test } from "@playwright/test"

import { createSchedulerEntries } from "../../apps/desktop/src/infrastructure/routines/scheduler-entries.ts"
import { routines, TEST_PRODUCT } from "./plugin-entry.ts"

test.skip(process.platform !== "win32", "Task Scheduler")

const run = promisify(execFile)
const { pluginEntry: { task, folder } } = TEST_PRODUCT

/** The tasks of the test's product, without the folder before their names. */
async function tasks(): Promise<string[]> {
  const { stdout } = await run("schtasks", ["/Query", "/FO", "CSV", "/NH"], { maxBuffer: 16 * 1024 * 1024 })
  return [...new Set([...stdout.matchAll(/^"\\([^"]+)"/gm)].flatMap(([, name]) => name?.startsWith(task) ? [name] : []))].sort()
}

test("Move from the plugin to Workbench: every task of the routine and their script go, and nothing else", async () => {
  const data = await mkdtemp(join(tmpdir(), "workbench-plugin-"))
  const before = process.env["LOCALAPPDATA"]
  process.env["LOCALAPPDATA"] = data
  const { moved, other } = routines()
  const script = (routine: string) => join(data, folder, "schedule", `${routine}.cmd`)
  /** What `schedule add` writes, the same since plugin 0.7.14: one task for each time of day, all with one script. */
  const add = async (routine: string, times: readonly string[]) => {
    await mkdir(join(data, folder, "schedule"), { recursive: true })
    await writeFile(script(routine), "@echo off\r\nexit /b 0\r\n")
    for (const [index, time] of times.entries()) {
      await run("schtasks", ["/Create", "/SC", "WEEKLY", "/D", "MON,THU", "/ST", time, "/TN", `${task} ${routine}${index === 0 ? "" : ` ${index + 1}`}`, "/TR", `cmd /c "${script(routine)}"`, "/F"])
    }
  }
  const entries = createSchedulerEntries([TEST_PRODUCT])
  try {
    expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(false)
    await add(moved, ["08:00", "16:00"])
    await add(other, ["08:00"])
    expect(await tasks()).toEqual([`${task} ${moved}`, `${task} ${moved} 2`, `${task} ${other}`].sort())
    expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(true)

    expect(await entries.remove(TEST_PRODUCT.id, moved)).toBeUndefined()

    expect(await tasks()).toEqual([`${task} ${other}`])
    expect([existsSync(script(moved)), existsSync(script(other))]).toEqual([false, true])
    expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(false)
  } finally {
    for (const name of await tasks()) await run("schtasks", ["/Delete", "/TN", name, "/F"])
    if (before === undefined) delete process.env["LOCALAPPDATA"]
    else process.env["LOCALAPPDATA"] = before
    await rm(data, { recursive: true, force: true })
  }
  expect(await tasks()).toEqual([])
})
