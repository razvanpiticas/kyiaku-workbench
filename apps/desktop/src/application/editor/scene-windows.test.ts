import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { LocalFile } from "./file-kinds.ts"
import { SceneWindows, type SceneHost } from "./scene-windows.ts"

const page = {}
const other = {}
const input = { projectId: "test", document: "<html>", id: "one", files: {} }
const file: LocalFile = { id: "local", kind: "Font", path: "/mine/file", name: "font.woff2", facts: { fingerprint: "a".repeat(64), sizeBytes: 120 }, changedAtMs: 1 }

function fixture() {
  const close = vi.fn()
  const where = vi.fn(() => Promise.resolve({ path: "loop.js", line: 12 }))
  let next = 0
  const open = vi.fn<SceneHost["open"]>(() => Promise.resolve({ process: ++next, where, close, port: { close: vi.fn() } }))
  const room = { totalBytes: 160, freeBytes: 40 }
  const held = new Map<number, number>()
  const tell = vi.fn()
  const files = { open: vi.fn((id: string) => Promise.resolve(id === file.id ? file : undefined)) }
  const read = vi.fn((_project: string, key: string, _signal: AbortSignal): Promise<string | undefined> => Promise.resolve(key === "known" ? "/studio/known" : undefined))
  const windows = new SceneWindows({ host: { open, room: () => room, held: () => held }, files, code: { read }, tell })
  windows.knows(page, ["scenes"])
  return { close, where, open, room, held, tell, windows, read }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test("the project file map resolves just once per text, names every missing path and stays with the page", async () => {
  const { windows, open, read, where, close } = fixture()
  const files = {
    "a.js": { code: "known" }, "also.js": { code: "known" }, "font.woff2": { file: "local" },
    "absent.js": { code: "absent" }, "bad.bin": { file: "absent file" },
  }
  expect((await windows.open({ ...input, files }, page))?.missing).toEqual(["absent.js", "bad.bin"])
  expect(read).toHaveBeenCalledTimes(2)
  const paths = open.mock.calls[0]?.[1]
  expect(paths?.has("a.js")).toBe(true)
  expect(paths?.has("absent.js")).toBe(false)
  expect(windows.asked(input.id, page)).toEqual([])
  expect(paths?.request("a.js")).toBe("/studio/known")
  expect(paths?.request("also.js")).toBe("/studio/known")
  expect(paths?.request("font.woff2")).toBe(file.path)
  windows.close(input.id, other)
  expect(await windows.where(input.id, other)).toBeNull()
  expect(where).not.toHaveBeenCalled()
  expect(await windows.where(input.id, page)).toEqual({ path: "loop.js", line: 12 })
  expect(close).not.toHaveBeenCalled()
  windows.left(page)
  expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

test("requests stay with one opening and its page, including named missing files and repeated reads", async () => {
  const { windows, open } = fixture()
  const files = { "images/one.png": { file: "local" }, "two.png": { file: "absent" }, "unused.png": { file: "local" } }
  await windows.open({ ...input, files }, page)
  await windows.open({ ...input, id: "two", files }, page)
  const paths = open.mock.calls[0]?.[1]
  paths?.request("images/one.png")
  expect(paths?.request("/mine/file")).toBeUndefined()
  expect(paths?.request("outsider.png")).toBeUndefined()
  const before = windows.asked(input.id, page)
  expect(before).toEqual(["images/one.png"])
  expect(paths?.request("two.png")).toBeUndefined()
  paths?.request("images/one.png")
  expect(before).toEqual(["images/one.png"])
  expect(windows.asked(input.id, other)).toEqual([])
  expect(windows.asked("two", page)).toEqual([])
  expect(windows.asked(input.id, page)).toEqual(["images/one.png", "two.png"])
  windows.close(input.id, page)
  expect(windows.asked(input.id, page)).toEqual([])
  await windows.open({ ...input, files }, page)
  paths?.request("unused.png")
  expect(windows.asked(input.id, page)).toEqual([])
  windows.dispose()
})

test("a page that leaves while code is on its way opens no window and the next page can use the same name", async () => {
  const { windows, open, read } = fixture()
  const pending = Promise.withResolvers<string>()
  read.mockReturnValueOnce(pending.promise)
  const opening = windows.open({ ...input, files: { "page.html": { code: "known" } } }, page)
  windows.left(page)
  expect(read.mock.calls[0]?.[2].aborted).toBe(true)
  expect(await windows.open(input, other)).toBeDefined()
  pending.resolve("late")
  expect(await opening).toBeUndefined()
  expect(open).toHaveBeenCalledOnce()
  expect(await windows.where(input.id, other)).not.toBeNull()
  windows.dispose()
})

test("two windows always open. Under pressure an unused window goes first, then only one taking over half of Workbench", async () => {
  const { windows, room, held, tell, close } = fixture()
  room.freeBytes = 20
  for (const id of ["one", "two"]) expect(await windows.open({ ...input, id }, page)).toBeDefined()
  expect(await windows.open({ ...input, id: "three" }, page)).toBeUndefined()
  room.freeBytes++
  expect(await windows.open({ ...input, id: "three" }, page)).toBeDefined()
  windows.seen("two", false, page)
  windows.seen("one", false, page)
  windows.seen("three", false, other)
  room.freeBytes = 10
  await vi.advanceTimersByTimeAsync(2000)
  expect(close).not.toHaveBeenCalled()
  room.freeBytes--
  await vi.advanceTimersByTimeAsync(4000)
  expect(tell.mock.calls.map(([, event]) => event)).toEqual(["two", "one"].map(id => ({ id, kind: "scenes.ended", why: "TookTooMuch", freeBytes: 9, wasSeen: false })))
  held.set(3, 10)
  held.set(4, 10)
  await vi.advanceTimersByTimeAsync(2000)
  expect(close).toHaveBeenCalledTimes(2)
  held.set(3, 11)
  await vi.advanceTimersByTimeAsync(2000)
  expect(close).toHaveBeenCalledTimes(3)
  expect(tell).toHaveBeenLastCalledWith(page, { id: "three", kind: "scenes.ended", why: "TookTooMuch", freeBytes: 9, wasSeen: true })
  expect(vi.getTimerCount()).toBe(0)
})

test("an older page hears no new events and a late crash never closes the next window of the same name", async () => {
  const { windows, tell, open } = fixture()
  await windows.open(input, other)
  const ended = open.mock.calls[0]?.[2]
  ended?.("Crashed")
  expect(tell).not.toHaveBeenCalled()
  await windows.open(input, page)
  ended?.("Crashed")
  expect(await windows.where(input.id, page)).not.toBeNull()
  open.mock.calls[1]?.[2]("Crashed")
  expect(tell).toHaveBeenCalledWith(page, { id: input.id, kind: "scenes.ended", why: "Crashed", freeBytes: 40, wasSeen: true })
})
