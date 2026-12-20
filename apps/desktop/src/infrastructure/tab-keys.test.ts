import { afterEach, expect, test, vi } from "vitest"

import { tabKeyOf } from "./tab-keys.ts"

const on = (platform: NodeJS.Platform) => vi.spyOn(process, "platform", "get").mockReturnValue(platform)
const press = (key: string, ...held: ("control" | "shift" | "alt" | "meta")[]) =>
  tabKeyOf({ key, control: held.includes("control"), shift: held.includes("shift"), alt: held.includes("alt"), meta: held.includes("meta") })
afterEach(() => vi.restoreAllMocks())

test("the tabs take the keys of Windows Terminal, and leave every other one to the shell and the agent", () => {
  on("win32")
  expect([press("T", "control", "shift"), press("W", "control", "shift"), press("Tab", "control"), press("Tab", "control", "shift")]).toEqual(["new", "close", "next", "previous"])
  for (const key of ["t", "w", "Tab", "c"]) {
    expect(press(key)).toBeUndefined()
    expect(press(key, "shift")).toBeUndefined()
    // AltGr arrives as both.
    expect(press(key, "control", "alt")).toBeUndefined()
  }
  expect([press("t", "control"), press("w", "control"), press("C", "control", "shift"), press("t", "meta")]).toEqual([undefined, undefined, undefined, undefined])
})

test("macOS has its own keys for tabs", () => {
  on("darwin")
  expect([press("t", "meta"), press("w", "meta"), press("Tab", "control"), press("T", "control", "shift")]).toEqual(["new", "close", "next", undefined])
})
