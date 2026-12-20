import type { Product, Result, Site } from "@workbench/contracts"
import { beforeEach, expect, test, vi } from "vitest"

import { PageTools, type PageDriver } from "./page-tools.ts"
import type { RecordPage, SavedChange } from "./reveal-change.ts"

const FUSEKI: Product = { id: "fuseki", label: "Fuseki" }
const VIEW = { address: "https://fuseki.dev/dashboard", title: "Work", width: 800, height: 600, scrollTop: 0, scrollHeight: 600 }
const signal = new AbortController().signal
const ITEM: RecordPage = { product: "fuseki", label: "Fuseki", entity: "KWB-7", webUrl: "https://fuseki.dev/dashboard/items/KWB-7", missing: "This item is missing." }
const CHANGE: SavedChange = { webUrl: ITEM.webUrl, title: "First launch", verb: "Created", fields: ["title"] }

let shown: Product | undefined
let interrupted: Product | undefined
let document: string | undefined
let tools: PageTools
const driver = {
  document: vi.fn<PageDriver["document"]>(() => Promise.resolve(document)),
  view: vi.fn<PageDriver["view"]>(() => Promise.resolve(VIEW)),
  read: vi.fn<PageDriver["read"]>(() => Promise.resolve({ text: "secret plan", complete: true })),
  capture: vi.fn<PageDriver["capture"]>(() => Promise.resolve({ mimeType: "image/png", data: "AA==" })),
  click: vi.fn<PageDriver["click"]>(() => Promise.resolve("done")),
  type: vi.fn<PageDriver["type"]>(() => Promise.resolve("done")),
  scroll: vi.fn<PageDriver["scroll"]>(() => Promise.resolve()),
  takeStopped: vi.fn<PageDriver["takeStopped"]>(),
}
const release = vi.fn()
/** Every session counts on from the last reading of any other. */
let readings: number
let inFront: boolean
const reveals = {
  save: vi.fn((_change: SavedChange) => "operation"),
  showSaved: vi.fn((_operation: string, _signal: AbortSignal) => Promise.resolve()),
  showAddress: vi.fn((_webUrl: string): Promise<Result<RecordPage>> => Promise.resolve({ ok: true, value: ITEM })),
}
const failure = vi.fn()
const visited: Site = { product: "fuseki", access: "member", load: "loading" }
const realms = {
  get onScreen() { return shown },
  get interrupted() { return interrupted },
  visit: vi.fn((_product: string, _address: string): Promise<Result<Site>> => Promise.resolve({ ok: true, value: visited })),
  settled: vi.fn(() => Promise.resolve()),
  seen: vi.fn(() => Promise.resolve()),
  takeStayed: vi.fn((_product: string) => false),
}

beforeEach(() => {
  vi.clearAllMocks()
  shown = FUSEKI
  readings = 0
  inFront = true
  interrupted = undefined
  document = "doc-1 /dashboard"
  tools = new PageTools({
    realms, reveals, drivers: { open: () => driver, nextReading: () => ++readings, release }, inFront: () => inFront, log: { failure },
    findPage: webUrl => webUrl.startsWith("https://fuseki.dev/") ? { product: "fuseki", address: webUrl } : undefined,
  })
})

const text = (result: Result<unknown>) => JSON.stringify(result)

test("a page is read under its product's name, within the limits", async () => {
  expect(await tools.read(signal)).toEqual({ ok: true, value: { product: "Fuseki", ...VIEW, text: "secret plan", complete: true } })
  expect(driver.read).toHaveBeenCalledWith(1, { bytes: 65_536, handles: 256 }, expect.any(AbortSignal))
})

test("without a page on screen nothing is asked and nothing is said about any page", async () => {
  shown = undefined
  for (const result of [await tools.read(signal), await tools.screenshot(signal), await tools.currentView(signal), await tools.click("e1-0", signal), await tools.scroll(5, signal)]) {
    expect(result).toMatchObject({ ok: false, error: { code: "denied" } })
  }
  expect(driver.document).not.toHaveBeenCalled()
  shown = FUSEKI
  document = undefined
  expect(await tools.read(signal)).toMatchObject({ ok: false, error: { code: "denied" } })
  expect(driver.read).not.toHaveBeenCalled()
})

test("a page that didn't load says so, and not that the member is missing", async () => {
  shown = undefined
  interrupted = FUSEKI
  const failed = { ok: false, error: { code: "offline", reason: "Fuseki couldn't load this page. Open another one, or ask the member to reload it.", recovery: "retry" } }
  realms.seen.mockRejectedValueOnce(new Error("never seen"))
  expect(await tools.navigate("https://fuseki.dev/dashboard/broken", signal)).toEqual(failed)
  expect(await tools.currentView(signal)).toEqual(failed)
})

test.each([
  ["the tab changed", () => { shown = { id: "mentat", label: "Mentat" } }],
  ["the product took the page away", () => { shown = undefined }],
  ["another page opened", () => { document = "doc-2 /dashboard" }],
  ["the site moved on without a new document", () => { document = "doc-1 /dashboard/items" }],
])("what was collected stays inside when %s meanwhile", async (_what, change) => {
  driver.read.mockImplementationOnce(() => {
    change()
    return Promise.resolve({ text: "secret plan", complete: true })
  })
  const result = await tools.read(signal)
  expect(result.ok).toBe(false)
  expect(text(result)).not.toContain("secret plan")
})

test("a handle counts for the latest reading of the same page only", async () => {
  expect(await tools.click("e1-0", signal)).toMatchObject({ error: { code: "stale" } })
  await tools.read(signal)
  expect(await tools.click("e1-3", signal)).toMatchObject({ ok: true })
  expect(driver.click).toHaveBeenCalledExactlyOnceWith(1, 3, expect.any(AbortSignal))
  await tools.read(signal)
  expect(await tools.type("e1-3", "x", signal)).toMatchObject({ error: { code: "stale" } })
  document = "doc-2 /dashboard"
  expect(await tools.type("e2-3", "x", signal)).toMatchObject({ error: { code: "stale" } })
  expect(driver.type).not.toHaveBeenCalled()
})

test("a stopped request is named at once, or with the next answer when it came later", async () => {
  await tools.read(signal)
  const request = "POST gateway.fuseki.dev/projectmanagement/sprints/1/close"
  const reason = `Workbench stopped this request of the site: ${request}. The member has to do that. An agent can't.`
  driver.takeStopped.mockReturnValueOnce(request)
  expect(await tools.click("e1-0", signal)).toMatchObject({ ok: false, error: { code: "denied", reason } })
  driver.takeStopped.mockReturnValueOnce(request)
  expect(await tools.currentView(signal)).toMatchObject({ ok: true, value: { stopped: reason } })
  expect(await tools.currentView(signal)).not.toHaveProperty("value.stopped")
})

test("a control that can't leave a page with unsaved changes says so, and only for its own try", async () => {
  await tools.read(signal)
  // The member's own try came before.
  let stayed = true
  realms.takeStayed.mockImplementation(() => {
    const before = stayed
    stayed = false
    return before
  })
  expect(await tools.click("e1-0", signal)).toMatchObject({ ok: true })
  driver.click.mockImplementationOnce(() => {
    stayed = true
    return Promise.resolve("done")
  })
  expect(await tools.click("e1-0", signal)).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("unsaved changes") } })
  expect(realms.takeStayed).toHaveBeenCalledWith("fuseki")
  expect(await tools.currentView(signal)).toMatchObject({ ok: true })
})

test("no picture leaves while a secret field is on screen or when it is too large", async () => {
  for (const problem of ["secret", "unknown", "tooLarge"] as const) {
    driver.capture.mockResolvedValueOnce(problem)
    expect(await tools.screenshot(signal)).toMatchObject({ ok: false })
  }
  expect(await tools.screenshot(signal)).toMatchObject({ ok: true, value: { image: { data: "AA==" } } })
})

test("only addresses of the products open, and only for a signed-in member", async () => {
  expect(await tools.navigate("https://elsewhere.test/", signal)).toMatchObject({ error: { reason: expect.stringContaining("Untrusted address") } })
  expect(realms.visit).not.toHaveBeenCalled()
  realms.visit.mockResolvedValueOnce({ ok: false, error: { code: "invalid", reason: "Sign in first", recovery: "signIn" } })
  expect(await tools.navigate("https://fuseki.dev/dashboard", signal)).toMatchObject({ error: { recovery: "signIn" } })
  expect(await tools.navigate("https://fuseki.dev/dashboard", signal)).toMatchObject({ ok: true, value: { product: "Fuseki" } })
  realms.visit.mockResolvedValueOnce({ ok: false, error: { code: "invalid", reason: "Unsaved changes", recovery: "review" } })
  expect(await tools.navigate("https://fuseki.dev/dashboard", signal)).toMatchObject({ error: { reason: "Unsaved changes" } })
  realms.seen.mockRejectedValueOnce(new Error("covered"))
  shown = undefined
  expect(await tools.navigate("https://fuseki.dev/dashboard", signal)).toMatchObject({ error: { code: "denied" } })
})

test("actions run one after the other", async () => {
  const order: string[] = []
  driver.read.mockImplementationOnce(async () => {
    order.push("read starts")
    await new Promise(resolve => setTimeout(resolve, 20))
    order.push("read ends")
    return { text: "", complete: true }
  })
  driver.scroll.mockImplementationOnce(() => {
    order.push("scroll")
    return Promise.resolve()
  })
  await Promise.all([tools.read(signal), tools.scroll(1, signal)])
  expect(order).toEqual(["read starts", "read ends", "scroll"])
})

test("an ended session answers nothing, not even what it was just reading", async () => {
  driver.read.mockImplementationOnce(() => {
    void tools.close()
    return Promise.resolve({ text: "secret plan", complete: true })
  })
  const result = await tools.read(signal)
  expect(result).toMatchObject({ ok: false, error: { reason: "This session ended." } })
  expect(text(result)).not.toContain("secret plan")
  expect(await tools.currentView(signal)).toMatchObject({ error: { reason: "This session ended." } })
  await tools.close()
  expect(release).toHaveBeenCalled()
})

test("an unexpected error keeps its details, and a cancelled action says so", async () => {
  driver.read.mockRejectedValueOnce(new Error("C:/secret/path"))
  const result = await tools.read(signal)
  expect(result).toMatchObject({ error: { code: "uncertain" } })
  expect(text(result)).not.toContain("path")
  expect(failure).toHaveBeenCalledOnce()
  expect(await tools.read(AbortSignal.abort())).toMatchObject({ error: { code: "cancelled" } })
})

test("a saved change is in the console at once, and its record opens after what the agent asked for before it", async () => {
  const order: string[] = []
  driver.read.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    order.push("read")
    return { text: "", complete: true }
  })
  reveals.showSaved.mockImplementation(async operation => {
    await new Promise(resolve => setTimeout(resolve, 5))
    order.push(operation)
  })
  reveals.save.mockReturnValueOnce("first").mockReturnValueOnce("second")
  driver.scroll.mockImplementationOnce(() => {
    order.push("scroll")
    return Promise.resolve()
  })
  const read = tools.read(signal)
  tools.saved(CHANGE)
  tools.saved(CHANGE)
  expect(reveals.save).toHaveBeenCalledTimes(2)
  await Promise.all([read, tools.scroll(1, signal)])
  expect(order).toEqual(["read", "first", "second", "scroll"])
})

test("show answers what the page shows, or why the member can't see the record", async () => {
  expect(await tools.show(ITEM.webUrl, signal)).toMatchObject({ ok: true, value: { product: "Fuseki", address: VIEW.address } })
  reveals.showAddress.mockResolvedValueOnce({ ok: false, error: { code: "invalid", reason: "No unique match", recovery: "review" } })
  expect(await tools.show(ITEM.webUrl, signal)).toMatchObject({ ok: false, error: { reason: "No unique match" } })
})

test("a change that is confirmed after the session ended stays out of the next one's console", async () => {
  await tools.close()
  tools.saved(CHANGE)
  expect(reveals.save).not.toHaveBeenCalled()
})

test("a session whose tab isn't on screen can't use or read the page, and its changes are still kept", async () => {
  inFront = false
  for (const result of [
    await tools.read(signal), await tools.currentView(signal), await tools.screenshot(signal), await tools.navigate("https://fuseki.dev/dashboard", signal),
    await tools.click("e1-0", signal), await tools.type("e1-0", "text", signal), await tools.scroll(5, signal),
  ]) expect(result).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("another tab of the console") } })
  expect(realms.visit).not.toHaveBeenCalled()
  expect(driver.document).not.toHaveBeenCalled()
  tools.saved(CHANGE)
  expect(reveals.save).toHaveBeenCalledOnce()
  inFront = true
  expect(await tools.read(signal)).toMatchObject({ ok: true })
})

test("a handle of one session never fits the reading of another", async () => {
  await tools.read(signal)
  readings += 1
  expect(await tools.click("e2-0", signal)).toMatchObject({ ok: false, error: { code: "stale" } })
  expect(driver.click).not.toHaveBeenCalled()
})
