import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExportOrder, LinkEvent, VideoExport } from "@workbench/contracts"
import * as whole from "../../apps/helper/src/infrastructure/whole-file.ts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ExportPace } from "../../apps/desktop/src/application/editor/export-pace.ts"
import { Exports } from "../../apps/desktop/src/application/editor/exports.ts"
import { KeptParts } from "../../apps/desktop/src/application/editor/kept-parts.ts"
import { FoundersFolders } from "../../apps/desktop/src/infrastructure/editor/computer-folders.ts"
import { ExportFiles } from "../../apps/desktop/src/infrastructure/editor/export-store.ts"
import { HabitsFile } from "../../apps/desktop/src/infrastructure/editor/habits-file.ts"
import { SqlitePartStore } from "../../apps/desktop/src/infrastructure/editor/part-store.ts"
import { seen, StandInEngine } from "../fixtures/stand-in-engine.ts"

const PROJECT = "0199f0d0-0000-7000-8000-0000000000a1"
const idOf = (number: number) => "0199f0d0-0000-7000-8000-0000000000e" + number
const orderOf = (number: number, changes: Partial<ExportOrder> = {}): ExportOrder => ({
  id: idOf(number), projectId: PROJECT, fileName: "My video", folder: "first", whenTaken: "KeepBoth", size: "AsRecorded",
  width: 1920, height: 1080, frameRate: 30, bitsPerSecond: 8_000_000, filmVersion: 3, frames: 600,
  stretches: [{ fromFrame: 0, toFrame: 300 }, { fromFrame: 300, toFrame: 600 }], sound: [], lines: [], ...changes,
})
const showing = (...letters: string[]): Pick<ExportOrder, "stretches" | "frames"> => ({
  frames: letters.length * 60, stretches: letters.map((letter, index) => ({ fromFrame: index * 60, toFrame: (index + 1) * 60, key: letter.repeat(64), frames: 60 })),
})
let own: string
let engine: StandInEngine
let exports: Exports
let kept: KeptParts
let events: LinkEvent[]
const target = (name: string) => join(own, "Benevox", name)
const video = (number: number): VideoExport | undefined => exports.list().find(({ id }) => id === idOf(number))
const lists = () => events.filter(event => event.kind === "stretches").map(({ indexes, needsPictures }) => [indexes, needsPictures])
const asked = (count: number) => seen(() => expect(events.filter(event => event.kind === "stretch")).toHaveLength(count))
const ended = (number: number, status: VideoExport["status"]) => seen(() => expect(video(number)?.status).toBe(status))
async function* pieces(text: string): AsyncGenerator<Uint8Array> { yield await Promise.resolve(Buffer.from(text)) }
async function draw(number: number, index: number, text = String(index)): Promise<void> {
  expect(await exports.take(idOf(number), index, pieces(text))).toBe(true)
  expect(await exports.drawn(idOf(number), index, true)).toBe(true)
}
async function drawAll(number: number, ...indexes: number[]): Promise<void> {
  await seen(() => expect(lists().at(-1)).toEqual([indexes, false]))
  for (const index of indexes) await draw(number, index, "drawn " + number + "." + index)
}
async function start(): Promise<void> {
  const files = new FoundersFolders({ videos: own, choose: () => Promise.resolve(undefined), open: () => Promise.resolve(""), reveal: () => undefined })
  kept = new KeptParts({ store: new SqlitePartStore(own), maker: () => Promise.resolve("this computer"), isNeeded: () => exports.isRunning, now: () => Date.now(), changed: () => undefined, cleared: () => undefined })
  exports = await Exports.open({
    engine, kept, files, copied: { of: () => Promise.resolve(new Map()) }, store: new ExportFiles(own),
    pace: new ExportPace({ habits: new HabitsFile(own), soundPartsAtOnce: 6 }), folderAt: id => id === "first" ? files.first : undefined,
    voices: { hold: () => () => undefined, isDone: () => Promise.resolve(true), nameOf: String, whenDone: () => Promise.resolve("") },
    recordings: { open: () => Promise.resolve(undefined), find: () => Promise.resolve(undefined) },
    tell: event => events.push(event), changed: () => undefined, makeWay: () => Promise.resolve(), failed: error => { throw error },
  })
}
beforeEach(async () => {
  own = await mkdtemp(join(tmpdir(), "workbench-scene-export-"))
  events = []
  engine = new StandInEngine()
  await start()
})
afterEach(async () => {
  await exports.dispose()
  await kept.dispose()
  await rm(own, { force: true, recursive: true })
})

test("a split order waits for the last piece, follows its scenes and reports missing rows", async () => {
  const full = orderOf(1)
  const group = idOf(6)
  const row = { group, name: "Blue", number: 2, of: 3 }
  const scenes = [{ name: "The title", fromFrame: 0, toFrame: 300, msAPicture: 50 }, { name: "The end", fromFrame: 300, toFrame: 600, msAPicture: 100 }]
  exports.rowFailed({ group, name: "Red", number: 1, why: "Missing picture", file: "flower.png" })
  const first = { ...full, row, scenes, stretches: full.stretches.slice(0, 1), sound: [], moreToCome: true, partInWords: "Verse two" }
  expect(await exports.start(first, "Agent")).toMatchObject({ ok: true, value: { status: "Waiting" } })
  expect(exports.list()).toHaveLength(0)
  expect(await exports.add({ id: full.id, stretches: full.stretches.slice(1), sound: full.sound })).toMatchObject({ ok: true, value: { whoAsked: "Agent" } })
  await asked(1)
  expect(video(1)).toMatchObject({ atScene: { name: "The title", number: 1, of: 2 }, partInWords: "Verse two", rows: { ...row, failed: [{ number: 1, name: "Red" }] } })
  await draw(1, 0)
  await asked(2)
  expect(video(1)).toMatchObject({ atScene: { name: "The end", number: 2, of: 2 } })
  await draw(1, 1)
  await ended(1, "Completed")
  expect(video(1)).toMatchObject({ reached: { name: "The end", number: 2, of: 2 } })
  exports.rowFailed({ group, name: "Rose", number: 3, why: "No file", file: null })
  expect(video(1)?.rows?.failed.map(failed => failed.number)).toEqual([1, 3])
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("0|1")
})

test("a stopped order finishes the current stretch, holds the part across a restart and continues with a fresh plan", async () => {
  const first = orderOf(1, showing("a", "b", "c"))
  await exports.start(first, "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[0, 1, 2], false]))
  expect(await exports.take(first.id, 0, pieces("whole"), 0)).toBe(true)
  const stopped = exports.stop(first.id)
  expect(await exports.drawn(first.id, 0, true)).toBe(true)
  expect(await stopped).toMatchObject({ status: "Stopped" })
  expect(video(1)?.wasClosed).toBeUndefined()
  expect(JSON.parse(await readFile(join(own, "exports.json"), "utf8"))).toEqual([])
  expect(JSON.parse(await readFile(join(own, "stopped-exports.json"), "utf8"))).toMatchObject([{ order: first, video: { status: "Stopped" } }])
  await exports.dispose()
  await kept.dispose()
  await start()
  expect(exports.goOn(first.id)).toMatchObject({ status: "Stopped" })
  expect(events.at(-1)).toMatchObject({ kind: "exportAgain", projectId: PROJECT, id: first.id })
  const next = orderOf(2, { ...showing("a", "d"), goesOn: first.id })
  expect(await exports.start({ ...next, projectId: idOf(9) }, "Agent")).toMatchObject({ ok: false })
  expect(await exports.start(next, "Person")).toMatchObject({ ok: true })
  await drawAll(2, 1)
  await ended(2, "Completed")
  expect(exports.find(first.id)).toMatchObject({ id: next.id, status: "Completed" })
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("whole|drawn 2.1")
})

test("a continued export keeps its finished work while a different export is ahead of it", async () => {
  const first = orderOf(1, showing("a", "b"))
  await exports.start(first, "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[0, 1], false]))
  expect(await exports.take(first.id, 0, pieces("whole"), 0)).toBe(true)
  const stopped = exports.stop(first.id)
  expect(await exports.drawn(first.id, 0, true)).toBe(true)
  await stopped
  await exports.start(orderOf(2, showing("c")), "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[0], false]))
  const next = orderOf(3, { ...showing("a", "d"), goesOn: first.id })
  expect(await exports.start(next, "Person")).toMatchObject({ ok: true, value: { status: "Waiting" } })
  await kept.giveWay(Infinity, [])
  expect(kept.find("a".repeat(64))).toBeDefined()
  await exports.cancel(idOf(2))
  await drawAll(3, 1)
  await ended(3, "Completed")
  await kept.giveWay(Infinity, [])
  expect(kept.find("a".repeat(64))).toBeUndefined()
})

test("a joined file gets whole pictures, a distinct sound part and the correct extension", async () => {
  const order = orderOf(1, { ...showing("c", "d"), kind: "WebM", pictures: { form: "Bgra", isSeeThrough: true }, size: "Hd720" })
  expect(await exports.start(order, "Person")).toMatchObject({ ok: true, value: { kind: "WebM" } })
  await seen(() => expect(lists().at(-1)).toEqual([[0, 1], true]))
  for (const index of [0, 1]) {
    expect(await exports.port(order.id, index)).toBeDefined()
    expect(await exports.drawn(order.id, index, true)).toBe(true)
  }
  await ended(1, "Completed")
  expect(engine.sounds[0]).toMatchObject({ isPcm: true })
  expect(engine.checks[0]).toMatchObject({ encoding: "WebM" })
  expect(await readFile(target("My video.webm"), "utf8")).toBe("whole pictures|whole pictures")
})

test("continuing one of two stopped exports survives an interruption on either side of the list change", async () => {
  for (const index of [1, 2]) {
    const order = orderOf(index, showing("a", "b"))
    await exports.start(order, "Person")
    await exports.stop(order.id)
  }
  const store = new ExportFiles(own)
  const [first, second] = await store.read()
  if (!first || !second) throw new Error("Missing stopped work")
  const next = orderOf(3, { ...showing("a", "b"), goesOn: first.video.id })
  const continued = { ...first, order: next, video: { ...first.video, id: next.id, status: "Running" as const } }
  const previous = await readFile(join(own, "stopped-exports.json"))
  const write = whole.writeWhole
  const interrupted = vi.spyOn(whole, "writeWhole").mockImplementation((path, data) =>
    path === join(own, "stopped-exports.json") ? write(path, data) : Promise.reject(new Error("No space left")))
  try {
    await expect(store.write([second, continued])).rejects.toThrow("No space left")
  } finally {
    interrupted.mockRestore()
  }
  expect(await new ExportFiles(own).read()).toEqual([first, second])
  await store.write([second, continued])
  // The replacement is on disk, but the removal from the stopped list didn't reach disk.
  await write(join(own, "stopped-exports.json"), previous)
  expect((await new ExportFiles(own).read()).map(({ video }) => video.id).sort()).toEqual([second.video.id, next.id].sort())
  // Repeated interruptions can leave both the old and intermediate stopped orders.
  const middle = { ...continued, video: { ...continued.video, status: "Stopped" as const } }
  const last = orderOf(4, { ...showing("a", "b"), goesOn: next.id })
  await write(join(own, "stopped-exports.json"), JSON.stringify([first, second, middle]))
  await write(join(own, "exports.json"), JSON.stringify([{ ...continued, order: last, video: { ...continued.video, id: last.id } }]))
  expect((await new ExportFiles(own).read()).map(({ video }) => video.id).sort()).toEqual([second.video.id, last.id].sort())
})

test("a GIF neither mixes a sound nor waits for a cleaned voice", async () => {
  const order = orderOf(1, { ...showing("e"), kind: "Gif", pictures: { form: "Bgra", isSeeThrough: false } })
  expect(await exports.start({ ...order, frameRate: 60 }, "Person")).toMatchObject({ ok: false, problem: { code: "NotUsable" } })
  expect(await exports.start(order, "Person")).toMatchObject({ ok: true })
  await seen(() => expect(lists().at(-1)).toEqual([[0], true]))
  expect(await exports.port(order.id, 0)).toBeDefined()
  expect(await exports.drawn(order.id, 0, true)).toBe(true)
  await ended(1, "Completed")
  expect(engine.sounds).toHaveLength(0)
  expect(await readFile(target("My video.gif"), "utf8")).toBe("whole pictures")
})
