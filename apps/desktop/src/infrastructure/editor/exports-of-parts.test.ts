import { createHash } from "node:crypto"
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExportOrder, LinkEvent } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test } from "vitest"

import { seen, StandInEngine } from "../../../../../tests/fixtures/stand-in-engine.ts"
import { CopiedRecordings } from "../../application/editor/copied-recordings.ts"
import { ExportPace } from "../../application/editor/export-pace.ts"
import type { ExportStore, FinishedFiles, KeptExport } from "../../application/editor/export-ports.ts"
import { Exports } from "../../application/editor/exports.ts"
import type { LocalFile, RecordingFile } from "../../application/editor/file-kinds.ts"
import { KeptParts } from "../../application/editor/kept-parts.ts"
import type { SoundPartFacts } from "../../application/editor/video-engine.ts"
import { SqlitePartStore } from "./part-store.ts"

/** The second recording is of another program than the first. The third is HEVC. */
const [RECORDING, SECOND, HEVC] = ["0199f0d0-0000-7000-8000-000000000001", "0199f0d0-0000-7000-8000-000000000002", "0199f0d0-0000-7000-8000-000000000003"]
const [PROJECT, OTHER] = ["0199f0d0-0000-7000-8000-0000000000a1", "0199f0d0-0000-7000-8000-0000000000a2"]
const idOf = (number: number) => `0199f0d0-0000-7000-8000-0000000000e${number}`
const keyOf = (letter: string) => letter.repeat(64)
/** Of a second of 1080p: its pictures, and its sound. */
const [PICTURE_BYTES, SOUND_BYTES] = [626_000, 24_000]
const SPARE = 1.05
/** Every stretch takes as long as so many pictures more, and the check of a file so many seconds. */
const [BEGUN, CHECK_S] = [3, 2]
/** Making its sound, a single part, takes so long, and holds the drawing up by so much. */
const [SOUND_S, SLOWER_S] = [3.7 / 2, 3.7 / 2 * 0.35]
/** Every picture of a recording is so large. */
const COPIED_BYTES = 10_000
/** Every stretch is 2 s of pictures, a letter for what it shows. */
const filmOf = (letters: string, changes: Partial<ExportOrder> = {}) => ({
  projectId: PROJECT, folder: "first", size: "AsRecorded" as const, width: 1920, height: 1080, frameRate: 30, bitsPerSecond: 8_000_000, frames: letters.length * 60,
  stretches: [...letters].map((letter, index) => ({ fromFrame: index * 60, toFrame: (index + 1) * 60, key: keyOf(letter), frames: 60 })),
  sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: letters.length * 2000, atMs: 0 }], ...changes,
})
const orderOf = (number: number, letters: string, changes: Partial<ExportOrder> = {}): ExportOrder => ({ ...filmOf(letters, changes), id: idOf(number), fileName: `Video ${number}`, whenTaken: "KeepBoth", filmVersion: 1, lines: [], ...changes })

let folder: string
let freeBytes: number
/** What the unfinished file takes of that. */
let unfinishedBytes: number
let isSameDisk: boolean
let isClean: boolean
let kept: KeptParts
let exports: Exports
let engine: StandInEngine
let faults: unknown[]
let events: LinkEvent[]
let saved: readonly KeptExport[]

const recordingOf = (id: string) => [RECORDING, SECOND, HEVC].includes(id) ? { kind: "Recording", path: `${id.slice(-1)}.mkv`, facts: { fingerprint: id } } as RecordingFile : undefined

/** Workbench as it starts, with what it kept before. */
async function start(): Promise<void> {
  const pace = new ExportPace({ habits: { exportPaces: () => Promise.resolve(undefined), rememberExportPaces: () => Promise.resolve() }, soundPartsAtOnce: 6 })
  kept = new KeptParts({ store: new SqlitePartStore(folder), maker: () => Promise.resolve("this computer"), isNeeded: () => false, now: () => Date.now(), cleared: () => undefined, partsCleared: keys => exports.partsCleared(keys), changed: () => undefined })
  const store: ExportStore = {
    read: () => Promise.resolve(saved), write: exports => Promise.resolve(void (saved = exports)), folder: () => Promise.resolve(folder), removeFolder: () => Promise.resolve(), stretchFile: (at, index) => join(at, `${index}`), soundFile: (_, index) => `${index}`,
    move: rename, freeBytes: () => Promise.resolve(1_000_000_000), isOnDiskOf: () => Promise.resolve(isSameDisk),
  }
  const files: FinishedFiles = {
    nameOf: path => path, canSave: () => Promise.resolve(true), freeBytes: () => Promise.resolve(freeBytes - unfinishedBytes), takenNames: () => Promise.resolve([]), makeFolder: () => Promise.resolve(), removeParts: () => Promise.resolve(void (unfinishedBytes = 0)), show: () => Promise.resolve(), play: () => Promise.resolve(true),
    parts: (path, name) => ({ video: join(path, name), srt: `${name}.srt`, vtt: `${name}.vtt` }), keep: async (path, name) => (await readFile(join(path, name))).length,
  }
  exports = await Exports.open({
    engine, kept,
    copied: new CopiedRecordings({
      kept, encodersAtMost: 1, recordings: { openRecording: id => Promise.resolve(recordingOf(id)) },
      indexes: { pictures: ({ facts: { fingerprint } }) => Promise.resolve(fingerprint === HEVC ? undefined : { index: "index", sets: "sets", encoder: fingerprint, bytes: new Uint32Array(6_000).fill(COPIED_BYTES) }) },
    }),
    pace, store, files, folderAt: id => id === "first" ? folder : undefined, tell: event => events.push(event), changed: () => undefined, makeWay: () => Promise.resolve(), failed: error => faults.push(error),
    recordings: { open: id => Promise.resolve<LocalFile | undefined>(recordingOf(id)), find: () => Promise.resolve(undefined) },
    voices: { hold: () => () => undefined, isDone: () => Promise.resolve(isClean), nameOf: String, whenDone: () => Promise.resolve("voice.mkv") },
  })
}
async function close(): Promise<void> {
  await exports.dispose()
  await kept.dispose()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-estimate-"))
  freeBytes = 1_000_000_000
  unfinishedBytes = 0
  isSameDisk = isClean = true
  engine = new StandInEngine()
  faults = []
  events = []
  saved = []
  await start()
})
afterEach(async () => {
  await close()
  await rm(folder, { recursive: true, force: true })
})

/** An export whose page draws every stretch that is missing, of so many bytes each. */
async function make(order: ExportOrder, drawn: string, bytes: number): Promise<void> {
  expect(await exports.start(order, "Person")).toMatchObject({ ok: true })
  for (const letter of drawn) {
    const index = order.stretches.findIndex(({ key }) => key === keyOf(letter))
    await seen(async () => expect(await exports.take(order.id, index, (async function* () { yield await Promise.resolve(new Uint8Array(bytes).fill(index)) })(), 0)).toBe(true))
    expect(await exports.drawn(order.id, index, true)).toBe(true)
  }
  await seen(() => expect(exports.list().find(({ id }) => id === order.id)?.status).toBe("Completed"))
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
    seconds: expect.closeTo(1.5 + 16 * (60 + BEGUN) / 90 + SLOWER_S + CHECK_S, 5) as number, sizeBytes: bytes, neededBytes: Math.ceil(bytes * SPARE) + Math.ceil(once * SPARE), freeBytes: 1_000_000_000, framesToDraw: 960, isLastKept: false,
  })
  await make(orderOf(1, first), "abcdef0123456789", 1_000_000)

  // One stretch is another one now, and the file goes to another disk than its parts.
  const changed = filmOf("abcdef0123456789abcd", { sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 40_000, atMs: 0, lines: [[[0, 0.5]]] }] })
  isSameDisk = false
  const sizeBytes = 20 * 1_000_000 + 40 * SOUND_BYTES
  expect(await estimate(changed, idOf(1))).toEqual({
    seconds: expect.closeTo(1.5 + SOUND_S + CHECK_S, 5) as number, sizeBytes, neededBytes: Math.ceil(sizeBytes * SPARE), freeBytes: 1_000_000_000, framesToDraw: 0, isLastKept: true,
  })
  // Nothing of it changed, but for a voice that nobody has heard clean yet.
  expect((await estimate(filmOf(first), idOf(1))).seconds).toBeCloseTo(1.5 + sizeBytes / 200_000_000 + CHECK_S, 5)
  isClean = false
  expect((await estimate(filmOf(first, { sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 40_000, atMs: 0, cleaned: "Medium" }] }), idOf(1))).seconds).toBeCloseTo(1.5 + SOUND_S + CHECK_S, 5)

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

/** The same film, with some of its stretches as they lie in a recording. The first letter of a film stands for its picture 600. */
const copying = (number: number, letters: string, copied: Readonly<Record<string, string>>, changes: Partial<ExportOrder> = {}): ExportOrder => {
  const order = orderOf(number, letters, changes)
  return { ...order, stretches: order.stretches.map((stretch, index) => {
    const recording = copied[letters[index] ?? ""]
    return recording === undefined ? stretch : { ...stretch, copied: { recording, fromPicture: 600 + index * 60 } }
  }) }
}
const video = (number: number) => exports.list().find(({ id }) => id === idOf(number))
const fileOf = (number: number) => readFile(join(folder, `Video ${number}`), "utf8")

test("what a recording has as it should be is neither drawn nor kept, and of more encoders than a file takes those with the fewest pictures are drawn", async () => {
  const order = copying(1, "abcdef", { b: RECORDING, c: RECORDING, e: SECOND, f: HEVC })
  expect(await estimate(order)).toMatchObject({ framesToDraw: 240, sizeBytes: 120 * COPIED_BYTES + 8 * PICTURE_BYTES + 12 * SOUND_BYTES })
  await make(order, "adef", 1)
  expect((await fileOf(1)).split("|").slice(1, 3)).toEqual(["1.mkv 660+60", "1.mkv 720+60"])
  expect(video(1)).toMatchObject({ madeSeconds: 8 })
  // Compared are the joins that are nearest to the beginning, the middle and the end, and those of a recording that is copied from for the first time.
  expect(engine.checks[0]?.places.map(({ picture, count, from: { kind } }) => [picture, count, kind])).toEqual([[0, 60, "Stretch"], [180, 60, "Stretch"], [300, 60, "Stretch"], [60, 120, "Recording"]])
  // All that it was made of and that is kept is here.
  expect(await estimate(copying(2, "abcdef", { b: RECORDING, c: RECORDING }), idOf(1))).toMatchObject({ framesToDraw: 0, isLastKept: true })
  await make(copying(2, "abcdef", { b: RECORDING, c: RECORDING }), "", 1)
  expect(engine.checks[1]?.places).toHaveLength(3)

  // Its recording can't give one run, so both stretches of that are drawn after all.
  engine.unreadable.add(660).add(720)
  await make(copying(3, "abcdef", { b: RECORDING, c: RECORDING }), "bc", 2)
  expect(video(3)).toMatchObject({ madeSeconds: 4 })
  expect(kept.copying(RECORDING)).toBe("Right")
  // Both lack for one reason, so the log hears of it once.
  expect(faults.map(String)).toEqual([`Error: Picture 1 of the export ${idOf(3)} is made anew: Its recording does not give it`])

  // The same pictures twice, drawn where a run is too short and copied where it isn't: each place is compared with what it has.
  const twice = orderOf(4, "0121")
  await make({ ...twice, stretches: twice.stretches.map((stretch, index) => index < 3 ? stretch : { ...stretch, copied: { recording: RECORDING, fromPicture: 780 } }) }, "012", 3)
  expect((await fileOf(4)).split("|").at(-1)).toBe("1.mkv 780+60")
  expect(engine.checks.at(-1)?.places.map(({ picture, from: { kind } }) => [picture, kind])).toEqual([[0, "Stretch"], [120, "Stretch"], [180, "Recording"]])
})

test("a file that came out wrong is made once more with nothing copied, its share never goes back, and the recording is not copied from again", async () => {
  const order = copying(1, "abcd", { b: RECORDING, c: RECORDING })
  engine.wrong.push([1])
  const shares: number[] = []
  const watch = setInterval(() => shares.push(video(1)?.percentDone ?? 0), 1)
  try {
    // The copied run may look wrong for what stands before it, so that is drawn anew too.
    await make(order, "adabc", 1_000)
  } finally {
    clearInterval(watch)
  }
  expect(engine.films.map(({ pictures }) => pictures.filter(({ copied }) => copied).length)).toEqual([2, 0])
  expect(video(1)).toMatchObject({ isMadeAgain: true, madeSeconds: 10 })
  expect(shares).toEqual(shares.toSorted((one, other) => one - other))
  expect(await fileOf(1)).not.toContain("mkv")
  expect(kept.isWhole(idOf(1))).toBe(true)
  expect(faults).toHaveLength(1)

  // What was drawn in its place is kept.
  expect(await estimate(copying(2, "abcde", { b: RECORDING, c: RECORDING, e: RECORDING }))).toMatchObject({ framesToDraw: 60 })
  await kept.clear()
  expect(await estimate(copying(2, "ab", { b: RECORDING }))).toMatchObject({ framesToDraw: 120 })
})

test("the second making of a file has the room of the first one", async () => {
  engine.wrong.push([1])
  const check = engine.check.bind(engine)
  engine.check = job => {
    unfinishedBytes = 2_000_000
    return check(job)
  }
  // Enough for one file and its parts, and not for two.
  freeBytes = 6_000_000
  await make(copying(1, "ab", { b: RECORDING }), "aab", 1)
  expect(video(1)).toMatchObject({ isMadeAgain: true })
})

test("a file that is wrong twice is not finished, and nothing of it stays that may be the reason", async () => {
  engine.wrong.push([], [])
  await exports.start(copying(1, "ab", { b: RECORDING }), "Person")
  const draw = async (index: number) => {
    await seen(async () => expect(await exports.take(idOf(1), index, (async function* () { yield await Promise.resolve(new Uint8Array(8)) })(), 0)).toBe(true))
    expect(await exports.drawn(idOf(1), index, true)).toBe(true)
  }
  await draw(0)
  // Something is wrong with all of it, and that is laid on what was copied.
  await draw(1)
  await seen(() => expect(video(1)?.status).toBe("Failed"))
  expect(video(1)).toMatchObject({ failure: null, cameOutWrong: true })
  expect([kept.find(keyOf("a")), kept.find(keyOf("b")), kept.size]).toEqual([undefined, undefined, 0])
  await make(orderOf(2, "a"), "a", 1)
})

/** The stretches that the page was asked for last. */
const lastList = () => events.findLast(event => event.kind === "stretches")
const give = (number: number, index: number, text: string, at: number) => exports.take(idOf(number), index, (async function* () { yield await Promise.resolve(Buffer.from(text)) })(), at)

test("a stretch in which something stands in for what this computer couldn't draw is in this file, and the next file has it drawn again", async () => {
  for (const [number, isMakeshift] of [[1, true], [2, false]] as const) {
    await exports.start(orderOf(number, "ab"), "Person")
    for (const index of number === 1 ? [0, 1] : [0]) {
      await seen(async () => expect(await give(number, index, `${number}${index}`, 0)).toBe(true))
      expect(await exports.drawn(idOf(number), index, true, isMakeshift && index === 0)).toBe(true)
    }
    await seen(() => expect(video(number)?.status).toBe("Completed"))
  }
  expect([await fileOf(1), await fileOf(2)].map(text => ["10", "11", "20"].filter(part => text.includes(part)))).toEqual([["10", "11"], ["11", "20"]])
})

test("a sleep, and the end of Workbench in the middle of an export, cost no stretch that was whole", async () => {
  await exports.start(orderOf(1, "abcd"), "Person")
  await seen(() => expect(lastList()).toMatchObject({ indexes: [0, 1, 2, 3] }))
  await give(1, 0, "a", 0)
  expect(await exports.drawn(idOf(1), 0, true)).toBe(true)
  await give(1, 1, "half of b", 0)
  exports.sleeps()
  exports.wakes()
  // Whatever the page or its chip was at may be lost, and what still comes of it fits nowhere.
  expect(lastList()).toMatchObject({ indexes: [1, 2, 3], needsPictures: false })
  expect(await give(1, 1, " and the rest", 9)).toBe(false)
  expect(await give(1, 1, "b", 0)).toBe(true)
  expect(await exports.drawn(idOf(1), 1, true)).toBe(true)
  await give(1, 2, "half of c", 0)

  await close()
  await start()
  expect(video(1)).toMatchObject({ status: "Stopped", wasClosed: true, failure: null })
  expect(await estimate(filmOf("abcd"))).toMatchObject({ framesToDraw: 120 })
  await make(orderOf(2, "abcd"), "cd", 1)
  expect(lastList()).toMatchObject({ exportId: idOf(2), indexes: [2, 3] })
  expect(await fileOf(2)).toBe("a|b|\u0002|\u0003")
  expect(video(2)).toMatchObject({ madeSeconds: 4 })
  expect(faults).toEqual([])
})

test("clearing the finished parts changes what the person sees, even after another restart", async () => {
  await exports.start(orderOf(1, "ab"), "Person")
  await seen(() => expect(lastList()).toMatchObject({ indexes: [0, 1] }))
  expect(await give(1, 0, "a", 0)).toBe(true)
  expect(await exports.drawn(idOf(1), 0, true)).toBe(true)
  await close()
  await start()
  expect(video(1)?.partsWereCleared).toBeUndefined()
  expect((await kept.clear()).ok).toBe(true)
  expect(video(1)).toMatchObject({ status: "Stopped", partsWereCleared: true, wasClosed: true })
  await close()
  await start()
  expect(video(1)?.partsWereCleared).toBe(true)
  expect(await estimate(filmOf("ab"))).toMatchObject({ framesToDraw: 120 })
})

test("the estimate names only an expensive scene that still needs pictures", async () => {
  const film = filmOf("ab", { scenes: [
    { name: "Glass", fromFrame: 0, toFrame: 60, msAPicture: 20000 },
    { name: "Copper", fromFrame: 60, toFrame: 120, msAPicture: 1400 },
  ] })
  expect((await estimate(film)).slowestScene).toEqual({ name: "Glass", msAPicture: 20000 })
  await make(orderOf(1, "a"), "a", 100)
  expect((await estimate(film)).slowestScene).toEqual({ name: "Copper", msAPicture: 1400 })
  await make(orderOf(2, "ab"), "b", 100)
  expect((await estimate(film)).slowestScene).toBeUndefined()
})

test("a damaged part of the sound and a loudness that has to be corrected go together: nothing of the old try is told or made any more", async () => {
  const parts: { readonly name: string, readonly file: string, readonly finish: () => Promise<void> }[] = []
  engine.soundPart = ({ lengthMs, loudness, file }, signal) => {
    const made = Promise.withResolvers<SoundPartFacts>()
    signal.addEventListener("abort", () => made.reject(signal.reason))
    const liftDb = loudness?.liftDb ?? 0
    const name = `part ${lengthMs === 60_800 ? 0 : 1}, ${liftDb} dB louder`
    parts.push({ name, file, finish: async () => {
      await writeFile(file, name)
      // Everything is 6 dB too soft at first.
      const energy = Array.from({ length: lengthMs / 100 }, () => 10 ** ((liftDb - 20 + 0.691) / 10))
      made.resolve({ bytes: name.length, sha256: createHash("sha256").update(name).digest("hex"), energy, peakDb: -20 })
    } })
    return made.promise
  }
  const made = () => parts.map(({ name }) => name).toSorted()
  const finish = async (name: string) => {
    const part = parts.find(part => part.name === name)
    if (!part) throw new Error(`Nobody makes ${name}`)
    await part.finish()
    return part
  }
  const film = { loudness: { liftDb: 0, lufs: -14, peakDb: -1 }, frameRate: 10, frames: 1_000, stretches: [{ fromFrame: 0, toFrame: 1_000, key: keyOf("a"), frames: 1_000 }], sound: [{ recording: RECORDING, track: 0, startMs: 0, endMs: 100_000, atMs: 0 }] }
  await exports.start(orderOf(1, "a", film), "Person")
  await seen(() => expect(made()).toEqual(["part 0, 0 dB louder", "part 1, 0 dB louder"]))
  const { file } = await finish("part 0, 0 dB louder")
  await seen(() => expect(kept.size).toBeGreaterThan(0))
  await exports.cancel(idOf(1))
  await writeFile(file.replace(/\.part$/, ""), "damaged")
  parts.splice(0)

  const second = make(orderOf(2, "a", film), "a", 1)
  // The other part, and the damaged one again, which nobody needs any more once the other one shows that both are too soft.
  await seen(() => expect(made()).toEqual(["part 0, 0 dB louder", "part 1, 0 dB louder"]))
  await finish("part 1, 0 dB louder")
  await seen(() => expect(made().filter(name => name.includes("6 dB"))).toEqual(["part 0, 6 dB louder", "part 1, 6 dB louder"]))
  await finish("part 0, 0 dB louder")
  // Told of a part that was read before.
  engine.tell({ kind: "Damaged", what: "Sound", index: 0, why: "Its bytes are others", soundTry: 0 })
  await finish("part 0, 6 dB louder")
  await finish("part 1, 6 dB louder")
  await second
  expect(parts).toHaveLength(4)
  expect(engine.heard).toEqual(["part 0, 6 dB louder", "part 1, 6 dB louder"])
})
