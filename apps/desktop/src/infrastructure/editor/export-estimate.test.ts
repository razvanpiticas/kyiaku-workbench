import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExportOrder } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { StandInEngine } from "../../../../../tests/fixtures/stand-in-engine.ts"
import { ExportPace } from "../../application/editor/export-pace.ts"
import type { ExportStore, FinishedFiles, KeptExport } from "../../application/editor/export-ports.ts"
import { Exports } from "../../application/editor/exports.ts"
import type { LocalFile } from "../../application/editor/file-kinds.ts"
import { KeptParts } from "../../application/editor/kept-parts.ts"
import { SqlitePartStore } from "./part-store.ts"

const RECORDING = "0199f0d0-0000-7000-8000-000000000001"
const [PROJECT, OTHER] = ["0199f0d0-0000-7000-8000-0000000000a1", "0199f0d0-0000-7000-8000-0000000000a2"]
const idOf = (number: number) => `0199f0d0-0000-7000-8000-0000000000e${number}`
const keyOf = (letter: string) => letter.repeat(64)
/** Of a second of 1080p: its pictures, and its sound. */
const [PICTURE_BYTES, SOUND_BYTES] = [626_000, 24_000]
const SPARE = 1.05
/** Every stretch is 2 s of pictures, a letter for what it shows. */
const filmOf = (letters: string, changes: Partial<ExportOrder> = {}) => ({
  projectId: PROJECT, folder: "first", size: "AsRecorded" as const, width: 1920, height: 1080, frameRate: 30, bitsPerSecond: 8_000_000, frames: letters.length * 60,
  stretches: [...letters].map((letter, index) => ({ fromFrame: index * 60, toFrame: (index + 1) * 60, key: keyOf(letter), frames: 60 })),
  sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: letters.length * 2000, atMs: 0 }], ...changes,
})
const orderOf = (number: number, letters: string, changes: Partial<ExportOrder> = {}): ExportOrder => ({ ...filmOf(letters, changes), id: idOf(number), fileName: `Video ${number}`, whenTaken: "KeepBoth", filmVersion: 1, lines: [], ...changes })

let folder: string
let freeBytes: number
let isSameDisk: boolean
let isClean: boolean
let kept: KeptParts
let exports: Exports

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-estimate-"))
  freeBytes = 1_000_000_000
  isSameDisk = isClean = true
  const pace = new ExportPace({ habits: { exportPaces: () => Promise.resolve(undefined), rememberExportPaces: () => Promise.resolve() }, soundPartsAtOnce: 6 })
  kept = new KeptParts({ store: new SqlitePartStore(folder), maker: () => Promise.resolve("this computer"), isNeeded: () => false, now: () => Date.now() })
  const store: ExportStore = {
    read: () => Promise.resolve<KeptExport[]>([]), write: () => Promise.resolve(), folder: () => Promise.resolve(folder), removeFolder: () => Promise.resolve(), stretchFile: (_, index) => `${index}`, soundFile: (_, index) => `${index}`,
    move: () => Promise.resolve(), freeBytes: () => Promise.resolve(1_000_000_000), isOnDiskOf: () => Promise.resolve(isSameDisk),
  }
  const files: FinishedFiles = {
    nameOf: path => path, canSave: () => Promise.resolve(true), freeBytes: () => Promise.resolve(freeBytes), takenNames: () => Promise.resolve([]), makeFolder: () => Promise.resolve(), removeParts: () => Promise.resolve(), show: () => Promise.resolve(), play: () => Promise.resolve(true),
    parts: (path, name) => ({ video: join(path, name), srt: `${name}.srt`, vtt: `${name}.vtt` }), keep: async (path, name) => (await readFile(join(path, name))).length,
  }
  exports = await Exports.open({
    engine: new StandInEngine(), kept, pace, store, files, folderAt: id => id === "first" ? folder : undefined, tell: () => undefined, changed: () => undefined, failed: error => { throw error },
    recordings: { open: id => Promise.resolve(id === RECORDING ? { kind: "Recording", path: "recording.mkv", facts: { fingerprint: "recording" } } as LocalFile : undefined), find: () => Promise.resolve(undefined) },
    voices: { hold: () => () => undefined, isDone: () => Promise.resolve(isClean), nameOf: String, whenDone: () => Promise.resolve("voice.mkv") },
  })
})
afterEach(async () => {
  await exports.dispose()
  await kept.dispose()
  await rm(folder, { recursive: true, force: true })
})

/** An export whose page draws every stretch that is missing, of so many bytes each. */
async function make(order: ExportOrder, drawn: string, bytes: number): Promise<void> {
  expect(await exports.start(order, "Person")).toMatchObject({ ok: true })
  for (const letter of drawn) {
    const index = order.stretches.findIndex(({ key }) => key === keyOf(letter))
    await vi.waitFor(async () => expect(await exports.take(order.id, index, (async function* () { yield await Promise.resolve(new Uint8Array(bytes).fill(index)) })(), 0)).toBe(true))
    expect(await exports.drawn(order.id, index, true)).toBe(true)
  }
  await vi.waitFor(() => expect(exports.list().find(({ id }) => id === order.id)?.status).toBe("Completed"))
}
const estimate = async (film: ReturnType<typeof filmOf>, lastExport: string | null = null) => {
  const answer = await exports.estimate({ ...film, lastExport })
  if (!answer.ok) throw new Error(answer.problem.code)
  return answer.value
}

test("an estimate counts what isn't here: to draw, to mix, and to write, and names what the export needs in its folder", async () => {
  // 40 s, of which 2 stand there twice.
  const first = "abcdef0123456789abce"
  const bytes = 40 * (PICTURE_BYTES + SOUND_BYTES)
  const once = 32 * PICTURE_BYTES + 40 * SOUND_BYTES
  expect(await estimate(filmOf(first))).toEqual({
    seconds: expect.closeTo(1.5 + 32 * 30 / 90, 5) as number, sizeBytes: bytes, neededBytes: Math.ceil(bytes * SPARE) + Math.ceil(once * SPARE), freeBytes: 1_000_000_000, framesToDraw: 960, isLastKept: false,
  })
  await make(orderOf(1, first), "abcdef0123456789", 1_000_000)

  // One stretch is another one now, and the file goes to another disk than its parts.
  const changed = filmOf("abcdef0123456789abcd", { sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 40_000, atMs: 0, lines: [[[0, 0.5]]] }] })
  isSameDisk = false
  const sizeBytes = 20 * 1_000_000 + 40 * SOUND_BYTES
  expect(await estimate(changed, idOf(1))).toEqual({
    seconds: expect.closeTo(1.5 + 3.7 + sizeBytes / 200_000_000, 5) as number, sizeBytes, neededBytes: Math.ceil(sizeBytes * SPARE), freeBytes: 1_000_000_000, framesToDraw: 0, isLastKept: true,
  })
  // Nothing of it changed, but for a voice that nobody has heard clean yet.
  expect((await estimate(filmOf(first), idOf(1))).seconds).toBeCloseTo(1.5 + sizeBytes / 200_000_000, 5)
  isClean = false
  expect((await estimate(filmOf(first, { sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 40_000, atMs: 0, cleaned: "Medium" }] }), idOf(1))).seconds).toBeCloseTo(1.5 + 3.7 + sizeBytes / 200_000_000, 5)

  await kept.forget([keyOf("a")])
  expect(await estimate(filmOf(first), idOf(1))).toMatchObject({ framesToDraw: 60, isLastKept: false })
  expect(await exports.estimate({ ...filmOf(first), folder: "elsewhere", lastExport: null })).toEqual({ ok: false, problem: { code: "FolderRefused" } })
  expect(await exports.estimate({ ...filmOf(first), files: [PROJECT], lastExport: null })).toEqual({ ok: false, problem: { code: "NotHere" } })
})

test("kept parts of other films count as free room and give way as soon as an export needs it", async () => {
  await make(orderOf(1, "ab", { projectId: OTHER }), "ab", 2_000_000)
  await make(orderOf(2, "cd"), "cd", 2_000_000)
  const film = filmOf("cdef")
  const { neededBytes } = await estimate(film)
  // Its own parts stay. What is only heard is a few bytes here.
  freeBytes = neededBytes - 3_000_000
  expect((await estimate(film)).freeBytes - freeBytes).toBeGreaterThanOrEqual(4_000_000)
  await make(orderOf(3, "cdef"), "ef", 2_000_000)
  expect([..."abcdef"].filter(letter => kept.find(keyOf(letter))).join("")).toBe("cdef")

  freeBytes = 1_000
  await writeFile(join(folder, "the founder's own"), "")
  expect(await exports.start(orderOf(4, "0123456789"), "Person")).toMatchObject({ ok: false, problem: { code: "NoRoom" } })
  expect(kept.find(keyOf("c"))).toBeDefined()
})
