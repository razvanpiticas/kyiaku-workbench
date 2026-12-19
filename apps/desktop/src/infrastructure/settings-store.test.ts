import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { Preferences } from "../application/preferences.ts"
import { FileSettingsStore } from "./settings-store.ts"

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "workbench-settings-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

const file = () => join(folder, "settings.json")

test("the first start creates a device that has not finished setup", async () => {
  const settings = await new FileSettingsStore(file()).read()
  expect(settings).toMatchObject({ schema: 1, setup: "new", enabled: false, large: false })
  expect(await new FileSettingsStore(file()).read()).toEqual(settings)
})

test("postponing and selecting survive a restart, and postponing starts nothing", async () => {
  const publish = vi.fn()
  const preferences = await Preferences.load(new FileSettingsStore(file()), { publish, failed: vi.fn() })
  await preferences.select({ agent: "codex", profileId: "default" })
  await preferences.defer()
  expect(publish).toHaveBeenCalledTimes(2)
  expect(await new FileSettingsStore(file()).read()).toMatchObject({ setup: "deferred", enabled: false, selected: { agent: "codex" } })
  expect(await readdir(folder)).toEqual(["settings.json"])
})

test("a version that couldn't replace the old one is cleaned up", async () => {
  const store = new FileSettingsStore(file())
  const settings = await store.read()
  await rm(file())
  await mkdir(file())
  await expect(store.write(settings)).rejects.toThrow()
  expect(await readdir(folder)).toEqual(["settings.json"])
})

test("damaged settings are reported and left as they are", async () => {
  await writeFile(file(), "{\"schema\":2}")
  await expect(new FileSettingsStore(file()).read()).rejects.toThrow(/damaged/)
  expect(await readFile(file(), "utf8")).toBe("{\"schema\":2}")
})

test("settings written before products were kept still open", async () => {
  const { products: _, ...older } = await new FileSettingsStore(file()).read()
  await writeFile(file(), JSON.stringify({ ...older, setup: "deferred" }))
  expect(await new FileSettingsStore(file()).read()).toEqual({ ...older, setup: "deferred", products: [] })
})
