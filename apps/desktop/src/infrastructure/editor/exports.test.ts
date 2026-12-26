import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExportOrder, LinkEvent, VideoExport } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test } from "vitest"

import { seen, StandInEngine } from "../../../../../tests/fixtures/stand-in-engine.ts"
import { ExportFolders, type ChosenFolder } from "../../application/editor/export-folders.ts"
import { ExportPace, type Paces } from "../../application/editor/export-pace.ts"
import { FileInUse } from "../../application/editor/export-ports.ts"
import { Exports } from "../../application/editor/exports.ts"
import type { LocalFile } from "../../application/editor/file-kinds.ts"
import { KeptParts } from "../../application/editor/kept-parts.ts"
import type { VoiceCleaning } from "../../application/editor/voice-cleaning.ts"
import { FullDisk } from "../../application/editor/video-engine.ts"
import { FoundersFolders } from "./computer-folders.ts"
import { ExportFiles } from "./export-store.ts"
import { HabitsFile } from "./habits-file.ts"
import { SqlitePartStore } from "./part-store.ts"

const RECORDING = "0199f0d0-0000-7000-8000-000000000001"
const SONG = "0199f0d0-0000-7000-8000-000000000003"
/** It was added, and isn't where it was any more. */
const MOVED = "0199f0d0-0000-7000-8000-000000000004"
const PROJECT = "0199f0d0-0000-7000-8000-0000000000a1"
const idOf = (number: number) => `0199f0d0-0000-7000-8000-0000000000e${number}`
const orderOf = (number: number, changes: Partial<ExportOrder> = {}): ExportOrder => ({
  id: idOf(number), projectId: PROJECT, fileName: "My video", folder: "first", whenTaken: "KeepBoth", size: "AsRecorded",
  width: 1920, height: 1080, frameRate: 30, bitsPerSecond: 8_000_000, filmVersion: 3, frames: 600,
  stretches: [{ fromFrame: 0, toFrame: 300 }, { fromFrame: 300, toFrame: 600 }],
  sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 20_000, atMs: 0 }], lines: [{ startMs: 0, endMs: 900, text: "Hi." }], ...changes,
})

const here = new Map([[RECORDING, { kind: "Recording", path: "recording.mkv", facts: { fingerprint: "recording" } } as LocalFile], [SONG, { kind: "Sound", path: "song.mp3", facts: { fingerprint: "song" } } as LocalFile]])

let folder: string
let own: string
let videos: string
let engine: StandInEngine
/** Until this resolves no voice is clean. */
let cleaned: PromiseWithResolvers<undefined>
let isClean: boolean
/** The voices that exports need. */
let held: string[]
let events: LinkEvent[]
let chosen: ChosenFolder | undefined
let paces: Partial<Paces> | undefined
let next: string | undefined
let isBusy: boolean[]
let faults: unknown[]
let computer: FoundersFolders
let folders: ExportFolders
let exports: Exports
let kept: KeptParts
let limitBytes: number | undefined

const habits = {
  exportFolder: () => Promise.resolve(chosen), rememberExportFolder: (folder: ChosenFolder) => Promise.resolve(void (chosen = folder)),
  exportPaces: () => Promise.resolve(paces), rememberExportPaces: (made: Partial<Paces>) => Promise.resolve(void (paces = made)),
}
const voices: Pick<VoiceCleaning, "hold" | "isDone" | "nameOf" | "whenDone"> = { isDone: () => Promise.resolve(isClean), nameOf: (track, strength) => `${track}-${strength}`, hold: (...[, track, strength]) => {
  const name = `${track}/${strength}`
  held.push(name)
  return () => { held = held.filter(other => other !== name) }
}, whenDone: async (_recording, track, strength, signal) => {
  const stopped = Promise.withResolvers<never>()
  signal.addEventListener("abort", () => stopped.reject(signal.reason))
  await Promise.race([cleaned.promise, stopped.promise])
  return `voice-${track}-${strength}.mkv`
} }
/** Workbench as it starts, on the same folders as before. */
async function start(): Promise<void> {
  computer = new FoundersFolders({ videos, choose: () => Promise.resolve(next), reveal: () => undefined, open: () => Promise.resolve("") })
  folders = new ExportFolders({ computer, habits, newId: () => `chosen ${next}`, promised: path => exports.underWay(path) })
  kept = new KeptParts({ store: new SqlitePartStore(own), maker: () => Promise.resolve("this computer"), isNeeded: () => exports.isRunning, now: () => Date.now(), cleared: () => undefined, changed: () => undefined, ...limitBytes !== undefined && { limitBytes } })
  exports = await Exports.open({
    engine, voices, kept, copied: { of: () => Promise.resolve(new Map()) }, pace: new ExportPace({ habits, soundPartsAtOnce: 6 }), store: new ExportFiles(own), files: computer, folderAt: id => folders.at(id),
    recordings: { open: id => Promise.resolve(here.get(id)), find: id => Promise.resolve(here.get(id) ?? (id === MOVED ? { name: "logo.png" } as LocalFile : undefined)) },
    tell: event => events.push(event), changed: isRunning => isBusy.push(isRunning), makeWay: () => Promise.resolve(), failed: error => faults.push(error),
  })
  await folders.usual()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-exports-"))
  own = join(folder, "own")
  videos = join(folder, "Videos")
  await Promise.all([mkdir(own), mkdir(videos)])
  engine = new StandInEngine()
  cleaned = Promise.withResolvers()
  isClean = false
  held = []
  events = []
  chosen = paces = next = limitBytes = undefined
  isBusy = []
  faults = []
  await start()
})
afterEach(async () => {
  await exports.dispose()
  await kept.dispose()
  await rm(folder, { recursive: true, force: true })
})

const video = (number: number): VideoExport | undefined => exports.list().find(({ id }) => id === idOf(number))
const target = (...name: string[]) => join(videos, "Benevox", ...name)
const wanted = () => events.filter(event => event.kind === "stretch").map(({ exportId, index, needsPictures }) => [exportId, index, needsPictures])
/** Every list of stretches that the page was asked for. */
const lists = () => events.filter(event => event.kind === "stretches").map(({ indexes, needsPictures }) => [indexes, needsPictures])
const asked = (count: number) => seen(() => expect(wanted()).toHaveLength(count))
async function* pieces(...texts: string[]): AsyncGenerator<Uint8Array> { for (const text of texts) yield Buffer.from(text) }
/** The page draws a stretch. */
async function draw(number: number, index: number, text = `${index}`): Promise<void> {
  await seen(() => expect(events).toContainEqual({ kind: "stretch", exportId: idOf(number), index, needsPictures: false }))
  expect(await exports.take(idOf(number), index, pieces(text))).toBe(true)
  expect(await exports.drawn(idOf(number), index, true)).toBe(true)
}
/** What the stretches of an order show, a letter for each. A page that knows that says it. */
const showing = (...letters: string[]): Pick<ExportOrder, "stretches" | "frames"> => ({
  frames: letters.length * 60, stretches: letters.map((letter, index) => ({ fromFrame: index * 60, toFrame: (index + 1) * 60, key: letter.repeat(64), frames: 60 })),
})
/** The page draws some stretches of the last list it was asked for, each in two pieces. */
async function drawAll(number: number, ...indexes: number[]): Promise<void> {
  await seen(() => expect(lists().at(-1)).toEqual([indexes, false]))
  for (const index of indexes) {
    const text = `drawn ${number}.${index}`
    expect(await exports.take(idOf(number), index, pieces(text.slice(0, 3)), 0)).toBe(true)
    expect(await exports.take(idOf(number), index, pieces(text.slice(3)), 3)).toBe(true)
    expect(await exports.drawn(idOf(number), index, true)).toBe(true)
  }
}
const ended = (number: number, status: VideoExport["status"]) => seen(() => expect(video(number)?.status).toBe(status))

test("a file is seen in its folder only when all of it is whole, with its subtitles beside it", async () => {
  engine.finishes = Promise.withResolvers()
  expect(await exports.start(orderOf(1), "Person")).toMatchObject({ ok: true, value: { status: "Running", folder: "Videos\u00A0›\u00A0Benevox", fileName: "My video", sizeBytes: 13_000_000 } })
  await draw(1, 0)
  // It is a little more than half of the drawing: its first picture had to be found in the recording.
  await seen(() => expect(video(1)?.percentDone).toBe(51))
  await draw(1, 1)
  await seen(() => expect(video(1)?.percentDone).toBeGreaterThanOrEqual(95))
  expect((await readdir(target())).filter(name => !name.startsWith("."))).toEqual([])
  engine.finishes.resolve(undefined)
  await ended(1, "Completed")
  expect((await readdir(target())).toSorted()).toEqual(["My video.mp4", "My video.srt", "My video.vtt"])
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("0|1")
  expect(engine.films[0]).toMatchObject({ frames: 600, pictures: [{ frames: 300, uses: 300 }, { frames: 300, uses: 300 }], sounds: 1 })
  expect(engine.sounds).toMatchObject([{ lengthMs: 20_000, loudness: null, sounds: [{ path: "recording.mkv", kind: "Recording", track: 0, fromMs: 0, toMs: 20_000, fileFromMs: 0 }] }])
  expect(video(1)).toMatchObject({ percentDone: 100, secondsLeft: null, tookSeconds: 1, sizeBytes: 3, isSeen: false })
  expect(await readdir(join(own, "exports"))).toEqual([])
  expect([isBusy.at(0), isBusy.at(-1)]).toEqual([true, false])
})

test("a film is refused with the name of the first file that isn't here, and else its engine hears how loud everything is", async () => {
  const lines: ExportOrder["sound"][number]["lines"] = [[[0, 0], [10, 1]], [[0, 0.28]]]
  const loudness = { liftDb: 6.2, lufs: -14, peakDb: -1 }
  const song = { recording: SONG, track: 0, startMs: 500, endMs: 20_500, atMs: 0, lines, clockPpm: 60 }
  expect(await exports.start(orderOf(1, { files: [RECORDING, MOVED, PROJECT] }), "Person")).toEqual({ ok: false, problem: { code: "NotHere", fileName: "logo.png" } })
  expect(await exports.start(orderOf(1, { files: [RECORDING, SONG], sound: [song], loudness }), "Person")).toMatchObject({ ok: true })
  await draw(1, 0)
  await draw(1, 1)
  await ended(1, "Completed")
  const [comesIn, level] = [[[0, 0], [10, 1], [20_000, 1]], [[0, 0.28], [20_000, 0.28]]]
  expect(engine.sounds).toMatchObject([{ loudness: { liftDb: 6.2, turnedDownDb: 0 }, sounds: [{ path: "song.mp3", kind: "Sound", track: 0, fromMs: 0, toMs: 20_000, fileFromMs: 500, lines: [comesIn, level], clockPpm: 60 }] }])
})

test("an export waits for a clean voice, sets right how loud it was expected, and ends with Cancel meanwhile", async () => {
  const lines: ExportOrder["sound"][number]["lines"] = [[[0, 1]]]
  const voice = { recording: RECORDING, track: 0, startMs: 0, endMs: 20_000, atMs: 0, lines }
  const changes: Partial<ExportOrder> = { sound: [{ ...voice, cleaned: "Medium", recordedLufs: -31 }, { ...voice, track: 1, cleaned: "Light" }, { ...voice, atMs: 20_000, cleaned: "Medium" }, { ...voice, track: 1 }] }
  await exports.start(orderOf(1, changes), "Person")
  // Nobody may stop them from the first picture on.
  expect(held).toEqual(["0/Medium", "1/Light"])
  await draw(1, 0)
  await draw(1, 1)
  await seen(() => expect(video(1)).toMatchObject({ status: "Running", percentDone: 90, secondsLeft: null }))
  expect(await exports.cancel(idOf(1))).toMatchObject({ status: "Cancelled", failure: null })
  expect(engine.sounds).toEqual([])
  expect(held).toEqual([])

  await exports.start(orderOf(2, changes), "Person")
  await draw(2, 0)
  await draw(2, 1)
  await seen(() => expect(video(2)).toMatchObject({ percentDone: 90, secondsLeft: null, waitsFor: "Voice" }))
  isClean = true
  cleaned.resolve(undefined)
  await ended(2, "Completed")
  // Now that it is clean, nobody is told of waiting for it.
  await exports.start(orderOf(3, changes), "Person")
  await draw(3, 0)
  await draw(3, 1)
  await ended(3, "Completed")
  expect(video(3)?.waitsFor).toBeUndefined()
  // It is 6 dB louder than it was recorded, so it gets as much quieter. How loud the other one is was known.
  const quieter: unknown = expect.closeTo(0.501, 3)
  expect(engine.sounds[0]?.sounds).toMatchObject([
    { path: "voice-0-Medium.mkv", kind: "Recording", track: 0, lines: [[[0, 1], [20_000, 1]], [[0, quieter], [20_000, quieter]]] }, { path: "voice-1-Light.mkv", track: 0, lines: [[[0, 1], [20_000, 1]]] },
    { path: "voice-0-Medium.mkv" }, { path: "recording.mkv", track: 1 },
  ])
})

test("exports are made one after another, and the next one begins by itself", async () => {
  await exports.start(orderOf(1), "Person")
  expect(await exports.start(orderOf(2, { projectId: RECORDING, lines: [] }), "Agent")).toMatchObject({ value: { status: "Waiting", fileName: "My video 2", whoAsked: "Agent" } })
  // The same order twice is one export.
  expect(await exports.start(orderOf(2), "Person")).toMatchObject({ value: { projectId: RECORDING } })
  // The name of a file that is still to come is taken.
  expect((await folders.usual()).takenNames.toSorted()).toEqual(["My video", "My video 2"])
  await draw(1, 0)
  expect(await exports.take(idOf(2), 0, pieces("early"))).toBe(false)
  expect(video(2)?.status).toBe("Waiting")
  await draw(1, 1)
  await draw(2, 0)
  await draw(2, 1)
  await ended(2, "Completed")
  expect(engine.films[1]?.subtitles).toBeNull()
  expect((await readdir(target())).toSorted()).toEqual(["My video 2.mp4", "My video.mp4", "My video.srt", "My video.vtt"])
})

test("one that is cancelled leaves nothing, whether it waited, was drawn or was joined", async () => {
  engine.finishes = Promise.withResolvers()
  for (const number of [1, 2, 3]) await exports.start(orderOf(number, { fileName: `Video ${number}` }), "Person")
  expect(await exports.cancel(idOf(3))).toMatchObject({ status: "Cancelled" })
  await draw(1, 0)
  expect(await exports.cancel(idOf(1))).toMatchObject({ status: "Cancelled", failure: null })
  expect(await exports.drawn(idOf(1), 1, true)).toBe(false)
  await draw(2, 0)
  await draw(2, 1)
  await seen(() => expect(video(2)?.percentDone).toBeGreaterThanOrEqual(95))
  expect(await exports.cancel(idOf(2))).toMatchObject({ status: "Cancelled" })
  expect(await readdir(target())).toEqual([])
  expect(await readdir(join(own, "exports"))).toEqual([])
  expect(faults).toEqual([])
})

test("closing Workbench cancels every export, and so does the next start after a crash", async () => {
  engine.finishes = Promise.withResolvers()
  await exports.start(orderOf(1), "Person")
  await exports.start(orderOf(2), "Person")
  await draw(1, 0)
  // What a crash leaves: the list and the files as they were in the middle.
  const list = await seen(async () => {
    const text = await readFile(join(own, "exports.json"), "utf8")
    expect(text).toMatch(/"Running"[^]*"Waiting"/)
    return text
  })
  await exports.dispose()
  expect(exports.list().map(({ status }) => status)).toEqual(["Cancelled", "Cancelled"])
  expect(await exports.start(orderOf(3), "Person").then(() => video(3)?.status)).toBe("Waiting")
  // Its list is written before the test writes its own.
  await exports.dispose()
  await kept.dispose()

  await writeFile(join(own, "exports.json"), list)
  await mkdir(join(own, "exports", idOf(1)), { recursive: true })
  await writeFile(join(own, "exports", idOf(1), "0.mp4"), "0")
  await writeFile(target(".My video.part.mp4"), "half")
  events = []
  await start()
  // No page and nothing that hears of exports is there yet.
  expect(events).toEqual([])
  expect(exports.list().map(({ status }) => status)).toEqual(["Cancelled", "Cancelled"])
  expect(await readdir(target())).toEqual([])
  expect(await readdir(join(own, "exports"))).toEqual([])
})

test("a damaged list of exports doesn't keep Workbench from starting", async () => {
  await writeFile(join(own, "exports.json"), "\0\0\0")
  await start()
  expect(exports.list()).toEqual([])
  expect(faults).toHaveLength(1)
  expect(await exports.start(orderOf(1), "Person")).toMatchObject({ ok: true })
})

test("a page that came anew is asked for the same stretch again, and nothing of the old try is in it", async () => {
  await exports.start(orderOf(1), "Person")
  await draw(1, 0)
  await asked(2)
  await exports.take(idOf(1), 1, pieces("half of "))
  exports.pageCame()
  await asked(3)
  await draw(1, 1)
  await ended(1, "Completed")
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("0|1")
})

test("no program begins for a stretch that nobody wants any more once the one before has let go of its file", async () => {
  engine.leaves = Promise.withResolvers()
  await exports.start(orderOf(1), "Person")
  await asked(1)
  await exports.take(idOf(1), 0, pieces("old "))
  exports.pageCame()
  const late = exports.take(idOf(1), 0, pieces("from the page before"))
  exports.pageCame()
  const last = exports.take(idOf(1), 0, pieces("too late"))
  const cancelled = exports.cancel(idOf(1))
  engine.leaves.resolve(undefined)
  expect(await Promise.all([late, last, cancelled])).toMatchObject([false, false, { status: "Cancelled" }])
  expect(engine.begun).toHaveLength(1)
})

test("from a stretch on that the page can't encode, the rest comes as whole pictures, and a second fault ends it", async () => {
  await exports.start(orderOf(1), "Person")
  await draw(1, 0)
  await asked(2)
  expect(await exports.port(idOf(1), 1)).toBeUndefined()
  expect(await exports.drawn(idOf(1), 1, false)).toBe(true)
  await asked(3)
  expect(wanted()[2]).toEqual([idOf(1), 1, true])
  expect(await exports.take(idOf(1), 1, pieces("encoded"))).toBe(false)
  expect(await exports.port(idOf(1), 1)).toBeDefined()
  expect(await exports.drawn(idOf(1), 1, true)).toBe(true)
  await ended(1, "Completed")
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("0|whole pictures")

  // A film can't take what the chip made. So it is no fault of the page's, which goes on with the next one meanwhile.
  await exports.start(orderOf(2, showing("a", "b", "c")), "Person")
  await seen(() => expect(lists()).toEqual([[[0, 1, 2], false]]))
  await exports.take(idOf(2), 0, pieces("a"), 0)
  expect(await exports.drawn(idOf(2), 0, true)).toBe(true)
  engine.fault = new Error("The pictures of a stretch go from 0 to 255 in their brightness")
  await expect(exports.take(idOf(2), 1, pieces("b"), 0)).rejects.toThrow()
  await seen(() => expect(lists().at(-1)).toEqual([[1, 2], true]))
  expect(await exports.port(idOf(2), 1)).toBeDefined()
  expect(await exports.drawn(idOf(2), 1, true)).toBe(true)
  expect(await exports.drawn(idOf(2), 2, false)).toBe(true)
  await ended(2, "Failed")
  expect(video(2)).toMatchObject({ failure: null, missingBytes: null })
  expect(lists().at(-1)).toEqual([[], true])
})

test("only what isn't here from before is asked for, wherever it stands now, and a damaged part is made again", async () => {
  await exports.start(orderOf(1, { ...showing("a", "b", "c", "b"), changedSeconds: null }), "Person")
  // The same pictures twice in one film are drawn once.
  await drawAll(1, 0, 1, 2)
  await ended(1, "Completed")
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("drawn 1.0|drawn 1.1|drawn 1.2|drawn 1.1")
  expect([video(1)?.madeSeconds, video(1)?.changedSeconds, wanted(), kept.isWhole(idOf(1))]).toEqual([6, null, [], true])

  // Another film of another project, with the same parts in another order and one of its own.
  const [damaged, gone] = ["c", "b"].map(letter => kept.find(letter.repeat(64))?.file ?? "")
  await writeFile(damaged ?? "", "drawn 1.X")
  await exports.start(orderOf(2, { ...showing("c", "a", "d"), projectId: RECORDING, changedSeconds: 2 }), "Person")
  await drawAll(2, 0, 2)
  await ended(2, "Completed")
  expect(await readFile(target("My video 2.mp4"), "utf8")).toBe("drawn 2.0|drawn 1.0|drawn 2.2")
  expect([video(2)?.madeSeconds, video(2)?.changedSeconds, kept.isWhole(idOf(1))]).toEqual([4, 2, false])

  // It sounds like the film before, so nothing of that is made but the parts that were damaged since.
  for (const name of (await readdir(join(own, "parts"), { recursive: true })).filter(one => one.endsWith(".aac"))) await writeFile(join(own, "parts", name), "noise")
  await rm(gone ?? "")
  await exports.start(orderOf(3, showing("b", "a", "b")), "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[0], false]))
  await exports.take(idOf(3), 0, pieces("again"), 0)
  expect(await exports.drawn(idOf(3), 0, true)).toBe(true)
  await ended(3, "Completed")
  expect(await readFile(target("My video 3.mp4"), "utf8")).toBe("again|drawn 1.0|again")
  expect(engine.sounds.map(({ lengthMs }) => lengthMs)).toEqual([8_000, 6_000, 6_000])
  expect(faults.map(String)).toEqual([`Error: Picture 0 of the export ${idOf(2)} is made anew: Its bytes are others`, `Error: Picture 0 of the export ${idOf(3)} is made anew: Its bytes are others`])
})

test("what was whole of a cancelled export is here for the next one, and a stretch that is sent anew begins anew", async () => {
  await exports.start(orderOf(1, showing("a", "b")), "Person")
  await drawAll(1, 0, 1).catch(() => undefined)
  await ended(1, "Completed")
  await exports.start(orderOf(2, showing("a", "c", "d")), "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[1, 2], false]))
  await exports.take(idOf(2), 1, pieces("c"), 0)
  expect(await exports.drawn(idOf(2), 1, true)).toBe(true)
  await exports.take(idOf(2), 2, pieces("half"), 0)
  expect(await exports.cancel(idOf(2))).toMatchObject({ status: "Cancelled" })
  expect(lists().at(-1)).toEqual([[], false])
  expect(await readdir(target())).not.toContain(".My video 2.part.mp4")

  await exports.start(orderOf(3, showing("a", "c", "d")), "Person")
  await seen(() => expect(lists().at(-1)).toEqual([[2], false]))
  await exports.take(idOf(3), 2, pieces("the first try, "), 0)
  // Its worker broke off, and another one begins with the first picture. What the first one still had under way fits nowhere.
  await exports.take(idOf(3), 2, pieces("d"), 0)
  expect(await exports.take(idOf(3), 2, pieces("late"), 15)).toBe(false)
  expect(await exports.drawn(idOf(3), 2, true)).toBe(true)
  await ended(3, "Completed")
  expect(await readFile(target("My video 2.mp4"), "utf8")).toBe("drawn 1.0|c|d")
})

test("a film whose parts are more than may be kept is whole, and what had no place is made again the next time", async () => {
  await exports.dispose()
  await kept.dispose()
  // Room for its sound and two of its three stretches.
  limitBytes = 25
  await start()
  await exports.start(orderOf(1, showing("a", "b", "c")), "Person")
  await drawAll(1, 0, 1, 2)
  await ended(1, "Completed")
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("drawn 1.0|drawn 1.1|drawn 1.2")
  expect([kept.size, kept.isWhole(idOf(1)), await readdir(join(own, "exports"))]).toEqual([23, false, []])
  await exports.start(orderOf(2, showing("a", "b", "c")), "Person")
  await drawAll(2, 2)
  await ended(2, "Completed")
})

test("the last finished export of each size stays in the list until its project is deleted", async () => {
  for (const [number, size] of [[1, "AsRecorded"], [2, "Hd1440"], [3, "AsRecorded"]] as const) {
    await exports.start(orderOf(number, { ...showing("a"), size }), "Person")
    if (number === 1) await drawAll(1, 0)
    await ended(number, "Completed")
    exports.reported(idOf(number))
  }
  expect(exports.list().map(({ id }) => id)).toEqual([idOf(1), idOf(2), idOf(3)])
  await exports.start(orderOf(4, showing("a")), "Person")
  await ended(4, "Completed")
  expect(exports.list().map(({ id }) => id)).toEqual([idOf(2), idOf(3), idOf(4)])
  exports.leave(PROJECT)
  expect(exports.list()).toEqual([])
})

test("a disk that fills up ends the export with what is missing, nothing of it stays, and the next one begins", async () => {
  await exports.start(orderOf(1), "Person")
  await asked(1)
  engine.fault = new FullDisk()
  // There is room for it as films usually are, and it is as large as its encoder may make it.
  computer.freeBytes = () => Promise.resolve(30_000_000)
  // Meanwhile the drive with the recording was unplugged.
  const recording = here.get(RECORDING)
  here.delete(RECORDING)
  await expect(exports.take(idOf(1), 0, pieces("0"))).rejects.toThrow()
  await ended(1, "Failed")
  if (recording) here.set(RECORDING, recording)
  // The 5 bytes of its sound that are here count as room, because all of the sound counts as new.
  expect(video(1)).toMatchObject({ failure: "DiskFull", missingBytes: 17_208_000 - 5 })
  expect(await readdir(target())).toEqual([])
  // An export that can't fit isn't begun: 20 hours of 4K.
  expect(await exports.start(orderOf(2, { frames: 2_160_000, height: 2160, width: 3840 }), "Person")).toMatchObject({ ok: false, problem: { code: "NoRoom" } })
  expect(await exports.start(orderOf(3), "Person")).toMatchObject({ ok: true })
  await draw(3, 0)
})

test("an older file of the name stays, or gives way only once the new one is whole", async () => {
  await mkdir(target())
  await writeFile(target("my video.MP4"), "older")
  await writeFile(target("My video.srt"), "older words")
  expect((await folders.usual()).takenNames.toSorted()).toEqual(["My video", "my video"])
  expect(await exports.start(orderOf(1), "Person")).toMatchObject({ value: { fileName: "My video 2" } })
  await draw(1, 0)
  await draw(1, 1)
  await ended(1, "Completed")

  engine.finishes = Promise.withResolvers()
  expect(await exports.start(orderOf(2, { fileName: "My video 2", whenTaken: "Replace", lines: [] }), "Person")).toMatchObject({ value: { fileName: "My video 2" } })
  await draw(2, 0, "new 0")
  await draw(2, 1, "new 1")
  await seen(() => expect(video(2)?.percentDone).toBeGreaterThanOrEqual(95))
  expect(await readFile(target("My video 2.mp4"), "utf8")).toBe("0|1")
  engine.finishes.resolve(undefined)
  await ended(2, "Completed")
  expect(await readFile(target("My video 2.mp4"), "utf8")).toBe("new 0|new 1")
  // The older words would not fit the new video.
  expect((await readdir(target())).toSorted()).toEqual(["My video 2.mp4", "My video.srt", "my video.MP4"])

  // One that is open in a player can't give way, so the new one goes beside it.
  const keep = computer.keep.bind(computer)
  computer.keep = (path, part, name) => name === "My video 2" ? Promise.reject(new FileInUse()) : keep(path, part, name)
  await exports.start(orderOf(3, { fileName: "My video 2", whenTaken: "Replace" }), "Person")
  await draw(3, 0)
  await draw(3, 1)
  await ended(3, "Completed")
  expect(video(3)?.fileName).toBe("My video 3")
})

test("a folder is kept for the next export, one that takes nothing is refused, and its place is never told", async () => {
  next = join(folder, "Desktop")
  await mkdir(next)
  const answer = await folders.choose()
  expect(answer).toMatchObject({ ok: true, value: { name: "Desktop", canSave: true, takenNames: [] } })
  expect(await folders.usual()).toEqual(answer.ok && answer.value)
  await exports.start(orderOf(1, { folder: `chosen ${next}` }), "Person")
  await draw(1, 0)
  await draw(1, 1)
  await ended(1, "Completed")
  expect(await readdir(next)).toContain("My video.mp4")
  next = undefined
  expect(await folders.choose()).toEqual({ ok: false, problem: { code: "Closed" } })

  computer.canSave = () => Promise.resolve(false)
  expect((await folders.usual()).canSave).toBe(false)
  expect(await exports.start(orderOf(2), "Person")).toEqual({ ok: false, problem: { code: "FolderRefused" } })
  expect(await exports.start(orderOf(2, { folder: "unknown" }), "Person")).toEqual({ ok: false, problem: { code: "FolderRefused" } })
  computer.canSave = () => Promise.resolve(true)
  expect(await exports.start(orderOf(2, { sound: [{ recording: PROJECT, track: 0, startMs: 0, endMs: 1, atMs: 0 }] }), "Person")).toEqual({ ok: false, problem: { code: "NotHere" } })
  // What is remembered at the same moment is all kept.
  const file = new HabitsFile(own)
  await Promise.all([file.rememberAsked(), file.rememberExportFolder({ id: idOf(1), path: videos }), file.rememberExportPaces({ Pictures: 2 })])
  const read = new HabitsFile(own)
  expect([await read.wasAsked(), await read.exportFolder(), await read.exportPaces()]).toEqual([true, { id: idOf(1), path: videos }, { Pictures: 2 }])

  // Paths hold the member's name.
  expect(JSON.stringify(events)).not.toContain(folder.split(/[\\/]/).at(-1))
})
