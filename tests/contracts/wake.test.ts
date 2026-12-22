import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { NoRoutines } from "../../apps/desktop/src/application/routine-work.ts"
import { WakeFile } from "../../apps/desktop/src/infrastructure/routines/wake-file.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { WakeFile as HelperWakeFile } from "../../apps/helper/src/infrastructure/wake-file.ts"

const AT = new Date("2026-12-23T01:00:00.000Z")
let data: string
let folder: HelperFolder
let plan: WakeFile
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), "workbench-wake-"))
  folder = new HelperFolder(data)
  plan = new WakeFile(folder)
})
afterEach(() => rm(data, { recursive: true, force: true }))

const read = () => new HelperWakeFile(folder.wakeFile).next()

test("the helper reads the time that the desktop wrote, until the desktop takes it back", async () => {
  await folder.enrol(crypto.randomUUID())
  expect(await read()).toBeUndefined()
  await plan.set(AT)
  expect(await read()).toEqual(AT)
  await plan.set(new Date(AT.getTime() + 60_000))
  expect(await read()).toEqual(new Date("2026-12-23T01:01:00.000Z"))
  await plan.set(undefined)
  expect(await read()).toBeUndefined()
})

test("without the member's consent there is no helper to wake anybody, and no folder of its own comes back", async () => {
  await plan.set(AT)
  await plan.set(undefined)
  expect(existsSync(join(data, "helper"))).toBe(false)
})

test("the time goes with the helper's folder", async () => {
  await folder.enrol(crypto.randomUUID())
  await plan.set(AT)
  expect(await folder.forget()).toBe(true)
  expect(await read()).toBeUndefined()
})

test("a damaged file names no time", async () => {
  await folder.enrol(crypto.randomUUID())
  for (const text of ["", "{", "{\"schema\":2,\"wakeAtUtc\":\"2026-12-23T01:00:00.000Z\"}", "{\"schema\":1,\"wakeAtUtc\":\"soon\"}"]) {
    await writeFile(folder.wakeFile, text)
    expect(await read()).toBeUndefined()
  }
})

test("a Workbench that runs no routines here plans no start, and its program may end at once", async () => {
  await folder.enrol(crypto.randomUUID())
  await plan.set(AT)
  const routines = new NoRoutines(plan)
  await routines.check()
  await routines.idle()
  expect(await read()).toBeUndefined()
})
