import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { installNavigationScript, NAVIGATION_ATTRIBUTE, NAVIGATION_VERSION, type NavigationScript } from "./navigation-script.ts"

const ANSWER_MS = 10_500

/** A document with the attribute of the contract, or without, and the events of the page's own world. */
class FakeDocument extends EventTarget {
  version: string | null = NAVIGATION_VERSION
  readonly documentElement = { getAttribute: (name: string) => name === NAVIGATION_ATTRIBUTE ? this.version : null }
}

let page: FakeDocument
let script: NavigationScript
/** Every detail that reached the page, as it arrived. */
let heard: { readonly type: string, readonly detail: unknown }[]

beforeEach(() => {
  vi.useFakeTimers()
  page = new FakeDocument()
  heard = []
  for (const type of ["kyiaku:navigate", "kyiaku:refresh"]) page.addEventListener(type, event => heard.push({ type, detail: (event as CustomEvent).detail }))
  vi.stubGlobal("document", page)
  installNavigationScript(NAVIGATION_ATTRIBUTE, NAVIGATION_VERSION, ANSWER_MS)
  script = (globalThis as unknown as { workbenchNavigation: NavigationScript }).workbenchNavigation
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const answer = (type: string, detail: unknown) => page.dispatchEvent(new CustomEvent(type, { detail }))

test("a page without the attribute hears nothing", async () => {
  page.version = null
  expect(await script.navigate("one", "https://fuseki.dev/dashboard/items/KWB-1")).toBe("unsupported")
  page.version = "2"
  expect(await script.refresh("two")).toBe("unsupported")
  expect(heard).toEqual([])
})

test("the page gets a JSON string, and only the answer with the same id counts", async () => {
  const asked = script.navigate("one", "https://fuseki.dev/dashboard/items/KWB-1")
  expect(heard).toEqual([{ type: "kyiaku:navigate", detail: JSON.stringify({ id: "one", href: "https://fuseki.dev/dashboard/items/KWB-1" }) }])
  answer("kyiaku:navigated", JSON.stringify({ id: "other", ok: false }))
  // Objects, text that doesn't parse and overlong text are no answer of the contract.
  answer("kyiaku:navigated", { id: "one", ok: false })
  answer("kyiaku:navigated", "{")
  answer("kyiaku:navigated", JSON.stringify({ id: "one", ok: false, reason: "x".repeat(5000) }))
  answer("kyiaku:refreshed", JSON.stringify({ id: "one", ok: false }))
  answer("kyiaku:navigated", JSON.stringify({ id: "one", ok: true }))
  expect(await asked).toBe("ok")
})

test.each([
  [{ ok: false, reason: "unsaved" }, "refused"],
  [{ ok: "yes" }, "refused"],
  [{ ok: true }, "ok"],
])("a refresh answered %j is %s", async (said, outcome) => {
  const asked = script.refresh("one")
  expect(heard).toEqual([{ type: "kyiaku:refresh", detail: JSON.stringify({ id: "one" }) }])
  answer("kyiaku:refreshed", JSON.stringify({ id: "one", ...said }))
  expect(await asked).toBe(outcome)
})

test("a site that doesn't answer in time counts as unanswered, and a late answer changes nothing", async () => {
  const asked = script.navigate("one", "https://mentat.business/dashboard")
  await vi.advanceTimersByTimeAsync(ANSWER_MS)
  expect(await asked).toBe("unanswered")
  const next = script.navigate("two", "https://mentat.business/dashboard")
  // The answer to the first event comes too late, and doesn't count for the second one.
  answer("kyiaku:navigated", JSON.stringify({ id: "one", ok: true }))
  answer("kyiaku:navigated", JSON.stringify({ id: "two", ok: false }))
  expect(await next).toBe("refused")
})
