import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { KeptParts, TELL_INTERVAL_MS } from "../../application/editor/kept-parts.ts"
import { SqlitePartStore } from "./part-store.ts"

const [PROJECT, COPY, OTHER] = ["project", "copy", "other"]
/** Parts of 4 MB, of which five fit. */
const [BYTES, LIMIT_BYTES] = [4_000_000, 20_000_000]
const keyOf = (letter: string) => letter.repeat(64)

let folder: string
let maker: string
let now: number
let isNeeded: boolean
/** Every size that was told. */
let told: (number | undefined)[]
let kept: KeptParts

/** Workbench as it starts, on the same folder as before. */
async function start(): Promise<void> {
  kept = new KeptParts({ store: new SqlitePartStore(folder), maker: () => Promise.resolve(maker), isNeeded: () => isNeeded, now: () => now += 1, cleared: () => undefined, changed: () => told.push(kept.size), limitBytes: LIMIT_BYTES })
  await kept.open()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-parts-"))
  maker = "Chromium 1"
  now = 0
  isNeeded = false
  told = []
  await start()
})
afterEach(async () => {
  vi.useRealTimers()
  await kept.dispose()
  await rm(folder, { recursive: true, force: true })
})

/** An export of a project makes a part. */
async function make(letter: string, project = PROJECT, bytes = BYTES): Promise<string | undefined> {
  const key = keyOf(letter)
  await writeFile(await kept.unfinished(key, "h264"), letter)
  return (await kept.keep({ key, ending: "h264", project, bytes, sha256: letter, about: "" }))?.file
}
const here = (...letters: string[]) => letters.filter(letter => kept.find(keyOf(letter))).join("")
const filesOf = async () => (await readdir(join(folder, "parts"), { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.name.startsWith("parts.db")).map(({ name }) => name).toSorted()
const all = ["a", "b", "c", "d", "e", "f", "9"]

test("what was longest unused goes first, what an export needs stays, and all together never take more than the limit", async () => {
  const letGo = kept.hold([keyOf("a")])
  for (const letter of ["a", "b", "c", "d", "e"]) await make(letter)
  expect([here(...all), kept.size]).toEqual(["abcde", LIMIT_BYTES])
  kept.use(OTHER, [keyOf("b")])
  await make("f", PROJECT, 5_000_000)
  // "a" is needed, "b" was used since, so "c" goes, and "d" for the rest.
  expect([here(...all), kept.size]).toEqual(["abef", 17_000_000])
  expect(await filesOf()).toEqual(["a", "b", "e", "f"].map(letter => `${keyOf(letter)}.h264`))

  // One that has no place even when all others are gone is refused, nothing goes for it, and its file still lies there.
  const others = kept.hold(["b", "e", "f"].map(keyOf))
  expect(await make("9")).toBeUndefined()
  await expect(access(await kept.unfinished(keyOf("9"), "h264"))).resolves.toBeUndefined()
  expect(here(...all)).toBe("abef")
  others()
  letGo()
  expect(await kept.giveWay(1, [keyOf("a")])).toBe(BYTES)
  expect(here(...all)).toBe("abf")
})

test("a part goes with the last project that uses it", async () => {
  for (const letter of ["a", "b", "c"]) await make(letter)
  kept.use(OTHER, [keyOf("b")])
  await kept.copied(PROJECT, COPY)
  await kept.deleted(PROJECT)
  expect(here(...all)).toBe("abc")
  await kept.deleted(COPY)
  expect(here(...all)).toBe("b")
  expect(await filesOf()).toEqual([`${keyOf("b")}.h264`])
})

test("an export is whole for as long as everything is here that it was made of", async () => {
  for (const letter of ["a", "b"]) await make(letter)
  expect(kept.isWhole("first")).toBe(false)
  kept.madeOf("first", PROJECT, [keyOf("a"), keyOf("b"), keyOf("a")], ["first"])
  kept.madeOf("second", PROJECT, [keyOf("b")], ["first", "second"])
  // A part that didn't fit was never here.
  kept.madeOf("large", PROJECT, [keyOf("b"), keyOf("c")], ["first", "second", "large"])
  expect(["first", "second", "large"].map(id => kept.isWhole(id))).toEqual([true, true, false])
  await kept.forget([keyOf("a")])
  expect(["first", "second"].map(id => kept.isWhole(id))).toEqual([false, true])
  kept.madeOf("third", PROJECT, [keyOf("b")], ["third"])
  expect(["second", "third"].map(id => kept.isWhole(id))).toEqual([false, true])
})

test("the parts are here after a start, without what a power cut left, and none of them is with another maker or a damaged list", async () => {
  await make("a")
  await writeFile(await kept.unfinished(keyOf("b"), "h264"), "half")
  await mkdir(join(folder, "parts", "cc"))
  await writeFile(join(folder, "parts", "cc", `${keyOf("c")}.h264`), "nobody's")
  await kept.dispose()
  await start()
  expect([here(...all), kept.size, await filesOf()]).toEqual(["a", BYTES, [`${keyOf("a")}.h264`]])

  // Newer video tools came while an export runs, which goes on with the old ones.
  maker = "Chromium 2"
  isNeeded = true
  await kept.copied(PROJECT, COPY)
  expect(here(...all)).toBe("a")
  isNeeded = false
  await kept.open()
  expect([here(...all), kept.size, await filesOf()]).toEqual(["", 0, []])

  await make("a")
  await kept.dispose()
  await writeFile(join(folder, "parts", "parts.db"), "no list at all".repeat(1_000))
  await start()
  expect([here(...all), kept.size, await filesOf()]).toEqual(["", 0, []])
  expect(await make("a")).toBeDefined()
})

test("clearing takes everything, unless an export runs or waits", async () => {
  await make("a")
  isNeeded = true
  expect(await kept.clear()).toEqual({ ok: false, error: { code: "denied", reason: "A video is being made. Wait until it is ready, or cancel it in Benevox.", recovery: "retry" } })
  expect(here(...all)).toBe("a")
  isNeeded = false
  expect(await kept.clear()).toEqual({ ok: true, value: undefined })
  expect([here(...all), kept.size, await filesOf()]).toEqual(["", 0, []])
})

test.runIf(process.platform === "win32")("a part whose file another program holds stays when the others are cleared, and goes the next time", async () => {
  const file = await make("a")
  await make("b")
  // SQLite holds a file so that Windows lets nobody remove it.
  const holder = new DatabaseSync(file ?? "")
  expect(await kept.clear()).toEqual({ ok: false, error: { code: "denied", reason: "Some of them are in use. Try again in a moment.", recovery: "retry" } })
  expect([here(...all), kept.size, await filesOf()]).toEqual(["a", BYTES, [`${keyOf("a")}.h264`]])
  holder.close()
  expect(await kept.clear()).toEqual({ ok: true, value: undefined })
  expect([kept.size, await filesOf()]).toEqual([0, []])
})

test("how much they take is told once they are open, and then once a second at most", async () => {
  await kept.dispose()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  told = []
  const opening = start()
  expect(kept.size).toBeUndefined()
  await opening
  expect(told).toEqual([0])
  for (const letter of ["a", "b"]) await make(letter)
  await kept.giveWay(1, [])
  // Nothing is told of what neither comes nor goes.
  kept.use(OTHER, [keyOf("b")])
  expect(told).toEqual([0])
  await vi.advanceTimersByTimeAsync(TELL_INTERVAL_MS)
  expect(told).toEqual([0, BYTES])
  await vi.advanceTimersByTimeAsync(TELL_INTERVAL_MS)
  await make("c")
  expect(told).toEqual([0, BYTES, 2 * BYTES])
  // Whoever clears them sees it at once.
  await kept.clear()
  expect(told).toEqual([0, BYTES, 2 * BYTES, 0])
})
