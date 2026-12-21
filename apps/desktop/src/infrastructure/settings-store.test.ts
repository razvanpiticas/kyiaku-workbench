import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TEXT_SCALE } from "@workbench/contracts"

import { Preferences } from "../application/preferences.ts"
import { FileSettingsStore } from "./settings-store.ts"

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "workbench-settings-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

const file = () => join(folder, "settings.json")

test("the first start creates a device that has not finished setup", async () => {
  const settings = await new FileSettingsStore(file()).read()
  expect(settings).toMatchObject({ schema: 1, setup: "new", enabled: false, textSize: "standard" })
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

test("settings that say large true read as Larger, and large false as Standard", async () => {
  const { textSize: _, ...current } = await new FileSettingsStore(file()).read()
  for (const [large, textSize] of [[true, "larger"], [false, "standard"]] as const) {
    await writeFile(file(), JSON.stringify({ ...current, large }))
    expect(await new FileSettingsStore(file()).read()).toEqual({ ...current, textSize })
  }
})

test("an old file keeps its choice through the next change, which writes textSize and no large", async () => {
  const { textSize: _, ...current } = await new FileSettingsStore(file()).read()
  await writeFile(file(), JSON.stringify({ ...current, large: true }))
  const preferences = await Preferences.load(new FileSettingsStore(file()), { publish: vi.fn(), failed: vi.fn() })
  await preferences.defer()
  const written = JSON.parse(await readFile(file(), "utf8")) as Record<string, unknown>
  expect(written).toMatchObject({ schema: 1, textSize: "larger", setup: "deferred" })
  expect(written).not.toHaveProperty("large")
})

test("a file with both fields keeps textSize, a file with neither reads as Standard, and a wrong large is damage", async () => {
  const { textSize: _, ...current } = await new FileSettingsStore(file()).read()
  await writeFile(file(), JSON.stringify({ ...current, large: true, textSize: "smallest" }))
  expect(await new FileSettingsStore(file()).read()).toMatchObject({ textSize: "smallest" })
  await writeFile(file(), JSON.stringify(current))
  expect(await new FileSettingsStore(file()).read()).toMatchObject({ textSize: "standard" })
  await writeFile(file(), JSON.stringify({ ...current, large: "yes" }))
  await expect(new FileSettingsStore(file()).read()).rejects.toThrow(/damaged/)
})

test("every size is a known one, with the scales the style sheet uses", async () => {
  const css = await readFile(join(import.meta.dirname, "../renderer/theme.css"), "utf8")
  for (const [size, scale] of Object.entries(TEXT_SCALE)) {
    if (size === "standard") expect(css).toContain("--text-scale:1;")
    else expect(css).toContain(`[data-text-size=${size}]{--text-scale:${String(scale).replace(/^0/, "")}}`)
  }
})
