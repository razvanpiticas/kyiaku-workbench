import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"
import type { Layout } from "@workbench/packaging/layout"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { failing, prepared, proven, relevant, trying } from "../domain/versions.ts"
import { BundleStore } from "./bundle-store.ts"

vi.mock("@workbench/helper/whole-file", { spy: true })

const signal = new AbortController().signal
let folder: string
let store: BundleStore

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-bundles-"))
  const layout: Layout = {
    archive: "zip",
    versions: () => join(folder, "versions"),
    program: version => join(version, "program.exe"),
    unpack: () => { throw new Error("Nothing is unpacked here") },
  }
  store = new BundleStore(join(folder, "installed"), layout)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

test("a computer without updates knows nothing and gets no folder", async () => {
  expect(await store.read()).toEqual({})
  expect(existsSync(join(folder, "versions"))).toBe(false)
})

test("a change is whole and stays", async () => {
  await store.change(known => failing(known, "0.2.0", "interrupted"), signal)
  await store.change(known => prepared(known, "0.2.0"), signal)
  expect(await store.read()).toEqual({ next: "0.2.0" })
  expect(JSON.parse(await readFile(join(folder, "versions", "bundles.json"), "utf8"))).toEqual({ schema: 1, next: "0.2.0" })
})

test.each(["", "{\"schema\":2}", "{\"schema\":1,\"active\":\"../../elsewhere\"}"])("a damaged record %j starts no version", async text => {
  await mkdir(join(folder, "versions"))
  await writeFile(join(folder, "versions", "bundles.json"), text)
  expect(await store.read()).toEqual({})
})

test("a change waits for a version that is being tried, and can be given up", async () => {
  await store.change(known => prepared(known, "0.2.0"), signal)
  const lock = await store.lock()
  expect(lock).toBeDefined()
  expect(await store.lock()).toBeUndefined()
  await store.write(trying(await store.read()))
  const waiting = store.change(known => known, signal)
  await expect(store.change(known => known, AbortSignal.timeout(150))).rejects.toThrow()
  await store.write(proven(await store.read()))
  lock?.release()
  expect(await waiting).toEqual({ active: "0.2.0" })
})

test("preparing a version again starts from nothing, and tidying keeps only what is known", async () => {
  for (const version of ["0.2.0", "0.3.0", "0.4.0"]) await writeFile(join(await store.prepare(version), "program.exe"), "")
  await store.prove("0.2.0")
  expect(await store.isProven("0.2.0")).toBe(true)
  expect(await store.isProven("0.3.0")).toBe(false)
  await store.prepare("0.2.0")
  expect(await store.isProven("0.2.0")).toBe(false)
  expect(existsSync(store.program("0.2.0"))).toBe(false)

  await store.tidy({ active: "0.3.0", failed: { version: "0.2.0", problem: "start" } })
  expect(existsSync(store.program("0.3.0"))).toBe(true)
  expect(existsSync(store.program("0.4.0"))).toBe(false)
  expect(existsSync(join(folder, "versions", "0.2.0"))).toBe(false)
}, 30_000)

test("discarding a version takes all its files and leaves the others", async () => {
  for (const version of ["0.2.0", "0.3.0"]) await writeFile(join(await store.prepare(version), "program.exe"), "")
  await store.discard("0.2.0")
  await store.discard("0.4.0")
  expect(existsSync(join(folder, "versions", "0.2.0"))).toBe(false)
  expect(existsSync(store.program("0.3.0"))).toBe(true)
})

test("the free space is what the system says about the disk of the versions", async () => {
  const { bavail, frsize } = await statfs(await store.prepare("0.2.0"))
  expect(Math.abs(await store.free() - bavail * frsize)).toBeLessThan(1024 * 1024 * 1024)
})

test("a record that a full disk refuses says so", async () => {
  vi.mocked(writeWhole).mockRejectedValueOnce(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }))
  await expect(store.change(known => failing(known, "0.2.0", "interrupted"), signal)).rejects.toMatchObject({ problem: "space" })
})

test("a version that proved itself is the chosen one, even when a full disk refused the record of it", async () => {
  await store.change(() => trying(prepared({ active: "0.1.5" }, "0.2.0")), signal)
  await store.prepare("0.2.0")
  expect(await store.read()).toEqual({ active: "0.1.5", trial: "0.2.0" })
  await store.prove("0.2.0")
  expect(await store.read()).toEqual({ active: "0.2.0" })
  // Whoever asks next finds nothing to change, so a disk that is still full refuses nothing.
  vi.mocked(writeWhole).mockRejectedValue(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }))
  try {
    expect(await store.change(known => relevant(known, "0.2.0"), signal)).toEqual({ active: "0.2.0" })
    expect(await store.change(known => relevant(known, "0.1.0"), signal)).toEqual({ active: "0.2.0" })
  } finally {
    vi.mocked(writeWhole).mockReset()
  }
})

test("ending the helpers takes a silent one of any version and leaves the app that runs beside it", async () => {
  const installed = join(folder, "program.exe")
  const updated = store.program("0.2.0")
  await store.prepare("0.2.0")
  for (const program of [installed, updated]) await copyFile(process.execPath, program)
  const runs = async (program: string, ...args: string[]) => {
    const child = spawn(program, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", "--", ...args], { stdio: "ignore" })
    await once(child, "spawn")
    return child
  }
  const app = await runs(installed)
  const helpers = [await runs(installed, "--helper", "run"), await runs(updated, "--helper", "run")]
  try {
    const ended = helpers.map(helper => once(helper, "exit"))
    await store.endHelpers()
    await Promise.all(ended)
    expect(app.exitCode ?? app.signalCode).toBeNull()
  } finally {
    const left = [app, ...helpers].filter(child => child.exitCode === null && child.signalCode === null)
    const gone = left.map(child => once(child, "exit"))
    for (const child of left) child.kill("SIGKILL")
    await Promise.all(gone)
  }
}, 30_000)

test.each([
  ["tidying", () => store.tidy({})],
  ["preparing it again", async () => { await store.prepare("0.2.0") }],
])("%s ends what still runs from a version, even if it answers nobody", async (_step, remove) => {
  const program = store.program("0.2.0")
  await store.prepare("0.2.0")
  await copyFile(process.execPath, program)
  const stuck = spawn(program, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" })
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  try {
    await Promise.all([once(stuck, "spawn"), once(other, "spawn")])
    const ended = once(stuck, "exit")
    await remove()
    await ended
    expect(existsSync(program)).toBe(false)
    expect(other.exitCode ?? other.signalCode).toBeNull()
  } finally {
    stuck.kill("SIGKILL")
    other.kill("SIGKILL")
  }
}, 30_000)
