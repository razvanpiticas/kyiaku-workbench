import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExportOrder, LinkEvent, VideoExport } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ExportFolders, type ChosenFolder } from "../../application/editor/export-folders.ts"
import { FileInUse } from "../../application/editor/export-ports.ts"
import { Exports } from "../../application/editor/exports.ts"
import type { LocalFile } from "../../application/editor/file-kinds.ts"
import type { VoiceCleaning } from "../../application/editor/voice-cleaning.ts"
import { FullDisk, type FinishJob, type StretchJob, type VideoEngine } from "../../application/editor/video-engine.ts"
import { FoundersFolders } from "./computer-folders.ts"
import { ExportFiles } from "./export-store.ts"
import { HabitsFile } from "./habits-file.ts"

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

const here = new Map([[RECORDING, { kind: "Recording", path: "recording.mkv" } as LocalFile], [SONG, { kind: "Sound", path: "song.mp3" } as LocalFile]])

/** An engine that writes what it is given, and stops where the test says. */
class Stand implements Pick<VideoEngine, "takeEncoded" | "takePictures" | "finish" | "lufs"> {
  /** Every stretch that was begun: whether as whole pictures, and its file. */
  readonly begun: { readonly isWhole: boolean, readonly file: string }[] = []
  /** What the next stretch fails with. */
  fault: Error | undefined
  finishes: PromiseWithResolvers<undefined> | undefined
  /** Until this resolves a stopped program holds its file. */
  leaves: PromiseWithResolvers<undefined> | undefined
  jobs: FinishJob[] = []

  /** How loud every cleaned voice turns out. */
  lufs() {
    return Promise.resolve(-25)
  }

  takeEncoded({ file }: StretchJob, signal: AbortSignal) {
    this.begun.push({ isWhole: false, file })
    const pieces: Uint8Array[] = []
    const ended = Promise.withResolvers<undefined>()
    signal.addEventListener("abort", () => ended.reject(signal.reason as Error))
    const { fault } = this
    this.fault = undefined
    if (fault) ended.reject(fault)
    const written = ended.promise.then(() => writeFile(file, Buffer.concat(pieces))).finally(() => this.leaves?.promise)
    written.catch(() => undefined)
    return { give: (piece: Uint8Array) => fault ? Promise.reject(fault) : Promise.resolve(void pieces.push(piece)), end: () => ended.resolve(undefined), written }
  }

  takePictures({ file }: StretchJob) {
    this.begun.push({ isWhole: true, file })
    return { port: { close: () => undefined }, written: writeFile(file, "whole pictures") }
  }

  async finish(job: FinishJob, onShare: (share: number) => void, signal: AbortSignal) {
    const stopped = Promise.withResolvers<never>()
    stopped.promise.catch(() => undefined)
    signal.addEventListener("abort", () => stopped.reject(signal.reason))
    this.jobs.push(job)
    await writeFile(job.video, "half")
    onShare(0.5)
    await Promise.race([this.finishes?.promise, stopped.promise])
    await writeFile(job.video, (await Promise.all(job.stretches.map(file => readFile(file, "utf8")))).join("|"))
    if (!job.subtitles) return
    await writeFile(job.subtitles.srt, "srt")
    await writeFile(job.subtitles.vtt, "vtt")
  }
}

let folder: string
let own: string
let videos: string
let engine: Stand
/** Until this resolves no voice is clean. */
let cleaned: PromiseWithResolvers<undefined>
/** The voices that exports need. */
let held: string[]
let events: LinkEvent[]
let chosen: ChosenFolder | undefined
let speed: number | undefined
let next: string | undefined
let isBusy: boolean[]
let faults: unknown[]
let computer: FoundersFolders
let folders: ExportFolders
let exports: Exports

const habits = {
  exportFolder: () => Promise.resolve(chosen), rememberExportFolder: (folder: ChosenFolder) => Promise.resolve(void (chosen = folder)),
  exportSpeed: () => Promise.resolve(speed), rememberExportSpeed: (made: number) => Promise.resolve(void (speed = made)),
}
const voices: Pick<VoiceCleaning, "hold" | "whenDone"> = { hold: (...[, track, strength]) => {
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
  exports = await Exports.open({
    engine, habits, voices, store: new ExportFiles(own), files: computer, folderAt: id => folders.at(id),
    recordings: { open: id => Promise.resolve(here.get(id)), find: id => Promise.resolve(here.get(id) ?? (id === MOVED ? { name: "logo.png" } as LocalFile : undefined)) },
    tell: event => events.push(event), changed: isRunning => isBusy.push(isRunning), failed: error => faults.push(error),
  })
  await folders.usual()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-exports-"))
  own = join(folder, "own")
  videos = join(folder, "Videos")
  await Promise.all([mkdir(own), mkdir(videos)])
  engine = new Stand()
  cleaned = Promise.withResolvers()
  held = []
  events = []
  chosen = speed = next = undefined
  isBusy = []
  faults = []
  await start()
})
afterEach(async () => {
  await exports.dispose()
  await rm(folder, { recursive: true, force: true })
})

const video = (number: number): VideoExport | undefined => exports.list().find(({ id }) => id === idOf(number))
const target = (...name: string[]) => join(videos, "Benevox", ...name)
const wanted = () => events.filter(event => event.kind === "stretch").map(({ exportId, index, needsPictures }) => [exportId, index, needsPictures])
const asked = (count: number) => vi.waitFor(() => expect(wanted()).toHaveLength(count))
async function* pieces(...texts: string[]): AsyncGenerator<Uint8Array> { for (const text of texts) yield Buffer.from(text) }
/** The page draws a stretch. */
async function draw(number: number, index: number, text = `${index}`): Promise<void> {
  await vi.waitFor(() => expect(events).toContainEqual({ kind: "stretch", exportId: idOf(number), index, needsPictures: false }))
  expect(await exports.take(idOf(number), index, pieces(text))).toBe(true)
  expect(await exports.drawn(idOf(number), index, true)).toBe(true)
}
const ended = (number: number, status: VideoExport["status"]) => vi.waitFor(() => expect(video(number)?.status).toBe(status))

test("a file is seen in its folder only when all of it is whole, with its subtitles beside it", async () => {
  engine.finishes = Promise.withResolvers()
  expect(await exports.start(orderOf(1), "Person")).toMatchObject({ ok: true, value: { status: "Running", folder: "Videos\u00A0›\u00A0Benevox", fileName: "My video", sizeBytes: 13_000_000 } })
  await draw(1, 0)
  await vi.waitFor(() => expect(video(1)?.percentDone).toBe(45))
  await draw(1, 1)
  await vi.waitFor(() => expect(video(1)?.percentDone).toBe(95))
  expect((await readdir(target())).filter(name => !name.startsWith("."))).toEqual([])
  engine.finishes.resolve(undefined)
  await ended(1, "Completed")
  expect((await readdir(target())).toSorted()).toEqual(["My video.mp4", "My video.srt", "My video.vtt"])
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("0|1")
  expect(engine.jobs[0]).toMatchObject({ lengthMs: 20_000, frames: 600, sound: [{ path: "recording.mkv", kind: "Recording", track: 0, startMs: 0, endMs: 20_000, atMs: 0 }] })
  expect(engine.jobs[0]?.loudness).toBeUndefined()
  expect(video(1)).toMatchObject({ percentDone: 100, secondsLeft: null, tookSeconds: 1, sizeBytes: 3, isSeen: false })
  expect(speed).toBeCloseTo(20)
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
  expect(engine.jobs[0]).toMatchObject({ loudness, sound: [{ path: "song.mp3", kind: "Sound", track: 0, startMs: 500, endMs: 20_500, atMs: 0, lines, clockPpm: 60 }] })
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
  await vi.waitFor(() => expect(video(1)).toMatchObject({ status: "Running", percentDone: 90, secondsLeft: null }), 3_000)
  expect(await exports.cancel(idOf(1))).toMatchObject({ status: "Cancelled", failure: null })
  expect(engine.jobs).toEqual([])
  expect(held).toEqual([])

  await exports.start(orderOf(2, changes), "Person")
  await draw(2, 0)
  await draw(2, 1)
  await vi.waitFor(() => expect(video(2)).toMatchObject({ percentDone: 90, secondsLeft: null }), 3_000)
  cleaned.resolve(undefined)
  await ended(2, "Completed")
  // It is 6 dB louder than it was recorded, so it gets as much quieter. How loud the other one is was known.
  expect(engine.jobs[0]?.sound).toMatchObject([{ path: "voice-0-Medium.mkv", kind: "Recording", track: 0, lines: [...lines, [[0, expect.closeTo(0.501, 3)]]] }, { path: "voice-1-Light.mkv", track: 0, lines }, { path: "voice-0-Medium.mkv" }, { path: "recording.mkv", track: 1, lines }])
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
  expect(engine.jobs[1]?.subtitles).toBeNull()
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
  await vi.waitFor(() => expect(engine.jobs).toHaveLength(1))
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
  const list = await vi.waitFor(async () => {
    const text = await readFile(join(own, "exports.json"), "utf8")
    expect(text).toMatch(/"Running"[^]*"Waiting"/)
    return text
  })
  await exports.dispose()
  expect(exports.list().map(({ status }) => status)).toEqual(["Cancelled", "Cancelled"])
  expect(await exports.start(orderOf(3), "Person").then(() => video(3)?.status)).toBe("Waiting")
  // Its list is written before the test writes its own.
  await exports.dispose()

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

test("when the page can't encode, everything is made anew from whole pictures, and a second fault ends it", async () => {
  await exports.start(orderOf(1), "Person")
  await draw(1, 0)
  await asked(2)
  expect(await exports.port(idOf(1), 1)).toBeUndefined()
  expect(await exports.drawn(idOf(1), 1, false)).toBe(true)
  await asked(3)
  expect(wanted()[2]).toEqual([idOf(1), 0, true])
  expect(video(1)?.percentDone).toBe(0)
  expect(await exports.take(idOf(1), 0, pieces("encoded"))).toBe(false)
  for (const index of [0, 1]) {
    expect(await vi.waitFor(async () => (await exports.port(idOf(1), index)) ?? Promise.reject(new Error("not yet")))).toBeDefined()
    expect(await exports.drawn(idOf(1), index, true)).toBe(true)
  }
  await ended(1, "Completed")
  expect(await readFile(target("My video.mp4"), "utf8")).toBe("whole pictures|whole pictures")

  await exports.start(orderOf(2), "Person")
  await asked(5)
  expect(await exports.drawn(idOf(2), 0, false)).toBe(true)
  await asked(6)
  expect(await exports.drawn(idOf(2), 0, false)).toBe(true)
  await ended(2, "Failed")
  expect(video(2)).toMatchObject({ failure: null, missingBytes: null })
})

test("a disk that fills up ends the export with what is missing, and nothing of it stays", async () => {
  await exports.start(orderOf(1), "Person")
  await asked(1)
  engine.fault = new FullDisk()
  // There is room for it as films usually are, and it is as large as its encoder may make it.
  computer.freeBytes = () => Promise.resolve(30_000_000)
  await expect(exports.take(idOf(1), 0, pieces("0"))).rejects.toThrow()
  await ended(1, "Failed")
  expect(video(1)).toMatchObject({ failure: "DiskFull", missingBytes: 17_208_000 })
  expect(await readdir(target())).toEqual([])
  // An export that can't fit isn't begun. 20,000 hours of 4K are too much for any disk.
  expect(await exports.start(orderOf(2, { frames: 2_160_000_000, height: 2160, width: 3840 }), "Person")).toMatchObject({ ok: false, problem: { code: "NoRoom" } })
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
  await vi.waitFor(() => expect(engine.jobs).toHaveLength(2))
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
  await Promise.all([file.rememberAsked(), file.rememberExportFolder({ id: idOf(1), path: videos }), file.rememberExportSpeed(2)])
  const read = new HabitsFile(own)
  expect([await read.wasAsked(), await read.exportFolder(), await read.exportSpeed()]).toEqual([true, { id: idOf(1), path: videos }, 2])

  // Paths hold the member's name.
  expect(JSON.stringify(events)).not.toContain(folder.split(/[\\/]/).at(-1))
})
