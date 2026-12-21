import type { Settings } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Preferences } from "./preferences.ts"

const NEW: Settings = { schema: 1, deviceId: "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11", setup: "new", textSize: "standard", enabled: false, products: [], folders: [] }

/** A disk that answers later, like a real one. */
function slowStore() {
  const written: Settings[] = []
  return {
    written,
    failNext: false,
    read: () => Promise.resolve(NEW),
    async write(settings: Settings) {
      await new Promise(resolve => setTimeout(resolve, 10))
      if (this.failNext) {
        this.failNext = false
        throw new Error("disk full")
      }
      written.push(settings)
    },
  }
}

test("choices made before the first one is saved are all kept", async () => {
  const store = slowStore()
  const preferences = await Preferences.load(store, { publish: vi.fn(), failed: vi.fn() })
  await Promise.all([preferences.select({ agent: "codex", profileId: "default" }), preferences.defer(), preferences.defer()])
  expect(store.written.at(-1)).toMatchObject({ setup: "deferred", selected: { agent: "codex" } })
  expect(store.written).toHaveLength(2)
  expect(preferences.current).toEqual(store.written.at(-1))
})

test("starting an agent remembers it and finishes setup", async () => {
  const preferences = await Preferences.load(slowStore(), { publish: vi.fn(), failed: vi.fn() })
  const profile = { agent: "codex", profileId: "default" } as const
  expect(await preferences.opened({ folder: "/work", profile })).toEqual({ ok: true, value: { ...NEW, setup: "continued", selected: profile, folders: ["/work"] } })
  expect(await preferences.defer()).toMatchObject({ value: { setup: "continued" } })
})

test("a choice that couldn't be saved fails alone", async () => {
  const store = slowStore()
  const publish = vi.fn()
  const failed = vi.fn()
  const preferences = await Preferences.load(store, { publish, failed })
  store.failNext = true
  const lost = preferences.select({ agent: "codex", profileId: "default" })
  const kept = preferences.defer()
  expect(await lost).toEqual({ ok: false, error: { code: "denied", reason: expect.stringContaining("couldn't be saved"), recovery: "retry" } })
  expect(failed).toHaveBeenCalledExactlyOnceWith(new Error("disk full"))
  expect(await kept).toEqual({ ok: true, value: { ...NEW, setup: "deferred" } })
  expect(publish).toHaveBeenCalledOnce()
})

test("text size and kept products are saved beside the other choices", async () => {
  const store = slowStore()
  const preferences = await Preferences.load(store, { publish: vi.fn(), failed: vi.fn() })
  await Promise.all([preferences.textSize("larger"), preferences.textSize("larger"), preferences.keep(["mentat"])])
  expect(store.written).toEqual([{ ...NEW, textSize: "larger" }, { ...NEW, textSize: "larger", products: ["mentat"] }])
})

test("kept products that couldn't be saved say what is lost", async () => {
  const store = slowStore()
  const preferences = await Preferences.load(store, { publish: vi.fn(), failed: vi.fn() })
  store.failNext = true
  expect(await preferences.keep(["mentat"])).toMatchObject({ ok: false, error: { reason: expect.stringContaining("may stay gray after a restart") } })
  expect(await preferences.keep(["mentat"])).toMatchObject({ ok: true })
})

test("the last folders come first, each once, and a shell counts until another one is chosen", async () => {
  const preferences = await Preferences.load(slowStore(), { publish: vi.fn(), failed: vi.fn() })
  for (const folder of ["/a", "/b", "/c", "/a", "/d", "/e", "/f"]) await preferences.opened({ folder })
  expect(preferences.current.folders).toEqual(["/f", "/e", "/d", "/a", "/c"])
  expect(preferences.current.setup).toBe("new")
  await preferences.opened({ folder: "/a", shell: "cmd" })
  await preferences.opened({ folder: "/b" })
  expect(preferences.current).toMatchObject({ shell: "cmd", folders: ["/b", "/a", "/f", "/e", "/d"] })
})

test("a folder the member picked comes first at once, before any tab opened there", async () => {
  const preferences = await Preferences.load(slowStore(), { publish: vi.fn(), failed: vi.fn() })
  await preferences.opened({ folder: "/a" })
  await preferences.opened({ folder: "/b" })
  expect(await preferences.chose("/a")).toMatchObject({ ok: true, value: { folders: ["/a", "/b"], setup: "new" } })
  expect(preferences.current.folders).toEqual(["/a", "/b"])
})
