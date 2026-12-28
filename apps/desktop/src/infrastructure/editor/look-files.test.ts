import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { LookFiles } from "./look-files.ts"

const NOW = Date.UTC(2026, 11, 28)
const DAY_MS = 24 * 60 * 60 * 1000
const LOGO = { name: "logo.png", fingerprint: "a".repeat(64), bytes: 6 }

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "look-files-")) })
afterEach(() => rm(folder, { recursive: true }))

async function* body(...pieces: readonly Uint8Array[]) {
  for (const piece of pieces) yield await Promise.resolve(piece)
}
const whole = () => body(Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5, 6))

test("a file is there only whole, in a folder of its own, and what was cut off or is another size leaves nothing", async () => {
  const files = new LookFiles({ folder, now: () => NOW })
  const kept = await files.keep(LOGO, whole())
  expect(kept?.path).toBe(join(folder, "looks", "a".repeat(16), "logo.png"))
  expect([...await readFile(kept?.path ?? "")]).toEqual([1, 2, 3, 4, 5, 6])
  expect([files.holds(kept?.path ?? ""), files.holds(join(folder, "logo.png"))]).toEqual([true, false])

  const cut = async function* () {
    yield await Promise.resolve(Uint8Array.of(1, 2, 3))
    throw new Error("The page is gone")
  }
  const other = { ...LOGO, fingerprint: "b".repeat(64) }
  await expect(files.keep(other, cut())).rejects.toThrow("The page is gone")
  expect(await files.keep(other, body(Uint8Array.of(1, 2)))).toBeUndefined()
  expect(await files.keep({ ...other, bytes: 5 }, whole())).toBeUndefined()
  expect(await readdir(join(folder, "looks"))).toEqual(["a".repeat(16)])

  await kept?.takeBack()
  expect(await readdir(join(folder, "looks"))).toEqual([])
})

test("what this computer lacks for a file is said before the first byte", async () => {
  const files = new LookFiles({ folder, now: () => NOW, freeBytes: () => Promise.resolve(1_000) })
  expect(await Promise.all([1_000, 1_250].map(bytes => files.missingFor(bytes)))).toEqual([0, 250])
})

test("too much is emptied from the longest unused on, but nothing that was used within ninety days", async () => {
  const lie = async (name: string, daysAgo: number) => {
    const own = join(folder, "looks", name)
    await mkdir(own, { recursive: true })
    await writeFile(join(own, "song.mp3"), new Uint8Array(100))
    await utimes(own, new Date(NOW - daysAgo * DAY_MS), new Date(NOW - daysAgo * DAY_MS))
  }
  for (const [name, daysAgo] of [["oldest", 200], ["older", 150], ["old", 120], ["asked-again", 300], ["new", 10]] as const) await lie(name, daysAgo)
  await writeFile(join(folder, "looks", ".DS_Store"), "written by the system")
  const files = new LookFiles({ folder, now: () => NOW, limitBytes: 350 })
  await files.used(join(folder, "looks", "asked-again", "song.mp3"))
  expect((await stat(join(folder, "looks", "asked-again"))).mtimeMs).toBe(NOW)

  await files.trim()
  expect((await readdir(join(folder, "looks"))).toSorted()).toEqual([".DS_Store", "asked-again", "new", "old"])
  await new LookFiles({ folder, now: () => NOW, limitBytes: 50 }).trim()
  expect((await readdir(join(folder, "looks"))).toSorted()).toEqual([".DS_Store", "asked-again", "new"])
  await new LookFiles({ folder: join(folder, "nothing-yet"), now: () => NOW }).trim()
})
