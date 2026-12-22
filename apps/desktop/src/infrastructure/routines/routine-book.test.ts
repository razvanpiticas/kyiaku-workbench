import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RunnerRoutine } from "@workbench/products"
import { afterEach, beforeEach, expect, test } from "vitest"

import type { BookedRoutines } from "../../application/routine-book.ts"
import { RoutineBookFile } from "./routine-book.ts"

const ACCOUNT = { id: "member", name: "member@example.test" }
/** Everything that the products say, which is more than Workbench draws. */
const routine = (name: string): RunnerRoutine => ({
  id: "0199f0d0-0000-7000-8000-000000000001", projectId: null, scope: "Shop", name, schedule: "0 1 * * *", timeZone: "UTC", isOn: true, canManage: true,
  agentName: null, paidServices: [], reportsTo: "the inbox of Shop in Mentat", nextUtc: "2026-12-23T01:00:00Z", hasNoProjects: false, runner: null, current: null, last: null,
})
const MISSED = { routineId: "0199f0d0-0000-7000-8000-000000000001", projectId: null, scheduledForUtc: "2026-12-22T01:00:00Z", reason: "SignedOut" } as const
const reading = (name: string): BookedRoutines => ({ account: ACCOUNT, routines: [routine(name)], notStarted: [MISSED] })

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "workbench-book-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

const open = () => RoutineBookFile.open(folder, () => new Date("2026-12-22T06:10:00Z"))

test("the next start knows what every product listed last, and the times that nobody could ask for", async () => {
  const book = await open()
  expect(book.read()).toEqual(new Map())
  // The page and the runner write by turns and don't wait for each other.
  await Promise.all([book.write("mentat", reading("Nightly linker")), book.write("fuseki", reading("Weekly linker")), book.write("mentat", reading("Heartbeat"))])

  expect((await open()).read()).toEqual(new Map([
    ["mentat", { ...reading("Heartbeat"), readAtUtc: "2026-12-22T06:10:00.000Z" }],
    ["fuseki", { ...reading("Weekly linker"), readAtUtc: "2026-12-22T06:10:00.000Z" }],
  ]))
})

test("a damaged file costs the rows and nothing else", async () => {
  const book = await open()
  await book.write("mentat", reading("Nightly linker"))
  const file = join(folder, "routines", "book.json")
  await writeFile(file, (await readFile(file, "utf8")).slice(0, 40))
  const again = await open()
  expect(again.read()).toEqual(new Map())
  await again.write("mentat", reading("Nightly linker"))
  expect((await open()).read().size).toBe(1)
})
