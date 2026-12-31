import type { LinkEvent, LinkInput } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { AgentLooks } from "./agent-looks.ts"
import { NOTHING_COPIED, type CopySources } from "./copied-recordings.ts"
import { Copies } from "./copies.ts"
import type { RecordingFile } from "./file-kinds.ts"
import type { KeptPart } from "./kept-parts.ts"
import { LineUps } from "./line-ups.ts"
import { MakingAhead } from "./making-ahead.ts"
import { Transcriptions } from "./transcriptions.ts"
import type { StretchJob, VideoEngine } from "./video-engine.ts"
import { VoiceCleaning } from "./voice-cleaning.ts"

const PROJECT = "0199f0d0-0000-7000-8000-0000000000a1"
const [OFFER, NEXT_OFFER] = ["0199f0d0-0000-7000-8000-0000000000e1", "0199f0d0-0000-7000-8000-0000000000e2"]
const [PAGE, OTHER_PAGE] = [{}, {}]
const ENOUGH_BYTES = 10_000_000_000
const RECORDING: RecordingFile = {
  id: "recording", kind: "Recording", name: "recording.mov", path: "/videos/recording.mov", changedAtMs: 1,
  facts: { fingerprint: "f".repeat(64), sizeBytes: 1, lengthMs: 60_000, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: [{ index: 0, name: null }] },
}

/** A film whose stretches show what the letters stand for. */
const offerOf = (letters: string, id = OFFER): LinkInput<"ahead.begin"> => ({
  id, projectId: PROJECT, width: 1920, height: 1080, frameRate: 30, bitsPerSecond: 8_000_000,
  stretches: [...letters].map((letter, index) => ({ fromFrame: index * 60, toFrame: (index + 1) * 60, key: letter.repeat(64), frames: 60 })),
})

/** What lies on the disk, by the first letter of its key. */
let disk: Map<string, string>
/** Until this resolves a stopped program holds its file. */
let leaves: PromiseWithResolvers<undefined> | undefined
let wholePictures: Parameters<VideoEngine["takePictures"]>[0][]
let kept: Map<string, KeptPart>
let used: string[]
let freeBytes: number
let hasPlace: boolean
let sources: CopySources
/** Whether something else goes first. */
let isBusy: () => boolean
let events: (readonly [page: object, event: Extract<LinkEvent, { kind: "stretches" }>])[]
let reports: Extract<LinkEvent, { kind: "ahead" }>[]
let faults: unknown[]
let ahead: MakingAhead
const rested = vi.fn()

function write({ file }: StretchJob, text: string) {
  disk.set(file, text)
  return { bytes: text.length, sha256: text }
}
const engine: Pick<VideoEngine, "takeEncoded" | "takePictures"> = {
  takeEncoded: (job, signal) => {
    let text = ""
    const ended = Promise.withResolvers<undefined>()
    signal.addEventListener("abort", () => ended.reject(signal.reason as Error))
    const written = ended.promise.then(() => write(job, text)).finally(() => leaves?.promise)
    written.catch(() => undefined)
    return { give: piece => Promise.resolve(void (text += Buffer.from(piece).toString())), end: () => ended.resolve(undefined), written }
  },
  takePictures: job => {
    wholePictures.push(job)
    return { port: { close: () => undefined }, written: Promise.resolve(write(job, "whole pictures")) }
  },
}

beforeEach(() => {
  disk = new Map()
  leaves = undefined
  wholePictures = []
  kept = new Map()
  used = []
  freeBytes = ENOUGH_BYTES
  hasPlace = true
  sources = NOTHING_COPIED
  isBusy = () => false
  events = []
  reports = []
  faults = []
  rested.mockClear()
  ahead = new MakingAhead({
    engine, rested,
    copied: { of: () => Promise.resolve(sources) },
    kept: {
      open: () => Promise.resolve(),
      find: key => kept.get(key),
      use: (project, keys) => used.push(`${project} ${keys.length}`),
      unfinished: key => Promise.resolve(key[0] ?? ""),
      keep: ({ key, bytes, sha256, about }) => {
        if (!hasPlace) return Promise.resolve(undefined)
        const part = { key, bytes, sha256, about, file: key[0] ?? "" }
        kept.set(key, part)
        return Promise.resolve(part)
      },
      discard: key => Promise.resolve(void disk.delete(key[0] ?? "")),
    },
    isBusy: () => isBusy(), freeBytes: () => Promise.resolve(freeBytes),
    tell: (page, event) => event.kind === "ahead" ? reports.push(event) : events.push([page, event]), failed: error => faults.push(error),
  })
})
afterEach(async () => {
  await ahead.stopAll()
  vi.useRealTimers()
})

const lists = () => events.map(([, { indexes }]) => indexes)
const asked = (...wanted: number[][]) => vi.waitFor(() => expect(lists()).toEqual(wanted))
const keptLetters = () => [...kept.keys()].map(key => key[0]).join("")
async function* pieces(text: string): AsyncGenerator<Uint8Array> { yield Buffer.from(text) }
/** The page draws one stretch. */
async function draw(index: number, id = OFFER): Promise<void> {
  expect(await ahead.take(id, index, pieces(`${index}`), 0)).toBe(true)
  expect(await ahead.drawn(id, index, true)).toBe(true)
}

test("the page that offers a film is asked for what isn't here, each picture once, and every stretch is kept as soon as it is whole", async () => {
  await ahead.makeWay()
  kept.set("b".repeat(64), {} as KeptPart)
  ahead.begin(offerOf("abcac"), PAGE)
  await asked([0, 2])
  expect(events.every(([page, { exportId, needsPictures }]) => page === PAGE && exportId === OFFER && !needsPictures)).toBe(true)
  await draw(0)
  await vi.waitFor(() => expect(keptLetters()).toBe("ba"))
  await draw(2)
  await vi.waitFor(() => expect(rested).toHaveBeenCalledOnce())
  expect([keptLetters(), used, disk.get("c")]).toEqual(["bac", [`${PROJECT} 5`], "2"])
  // All of it is here, so nothing is asked for again.
  ahead.look()
  await ahead.makeWay()
  ahead.begin(offerOf("abc", NEXT_OFFER), PAGE)
  await ahead.makeWay()
  expect([lists(), faults]).toEqual([[[0, 2]], []])
})

test("the page can play all stretches with a kept key immediately, including repeats, until it leaves", async () => {
  const key = "a".repeat(64)
  kept.set(key, { key, file: "a.h264", bytes: 42, sha256: "", about: "" })
  ahead.begin({ ...offerOf("aba"), tellsKept: true }, PAGE)
  await asked([1])
  expect(reports).toEqual([{ kind: "ahead", id: OFFER, kept: [0, 2], share: 2 / 3, msAPicture: 0 }])
  expect(ahead.part(OTHER_PAGE, key)).toBeUndefined()
  expect(ahead.part(PAGE, key)).toBe("a.h264")
  await draw(1)
  await vi.waitFor(() => expect(rested).toHaveBeenCalledOnce())
  expect(reports.at(-1)).toMatchObject({ kept: [0, 1, 2], share: 1 })
  expect(ahead.part(PAGE, key)).toBe("a.h264")
  ahead.left(PAGE)
  expect(ahead.part(PAGE, key)).toBeUndefined()
})

test("whatever somebody waits for goes first: the page stops at once, and is asked for the rest when that is over", async () => {
  /** Ends when it is stopped. */
  const untilStopped = (signal: AbortSignal) => new Promise<never>((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason as Error)) })
  const [look, failed, tell] = [() => ahead.look(), () => undefined, () => undefined]
  const words = new Transcriptions({
    engine: { listen: (_job, _onPart, signal) => untilStopped(signal) }, sounds: { sound: () => Promise.resolve({ heard: "sound", levels: "levels" }), dropSound: () => Promise.resolve() },
    words: { read: () => Promise.resolve([]), write: () => Promise.resolve() }, tell, failed, began: look, rested: look,
  })
  const voices = new VoiceCleaning({ voices: { voiceName: String, voice: () => Promise.resolve(undefined), makeVoice: (_recording, _track, _strength, _onShare, signal) => untilStopped(signal) }, tell, changed: look, failed })
  const lineUps = new LineUps({ files: { openRecording: () => Promise.resolve(RECORDING) }, engine: { lineUp: (_job, signal) => untilStopped(signal) }, changed: look })
  const looks = new AgentLooks({ tell, newId: () => "look", changed: look })
  const copies = new Copies({
    engine: { copy: (_job, _onPart, signal) => untilStopped(signal) }, isWriting: () => false, tell, failed, changed: look,
    folders: { folder: () => Promise.resolve("copy"), made: () => Promise.resolve([]), fileOf: String, trim: () => Promise.resolve() },
  })
  let isExporting = false
  isBusy = () => isExporting || words.isWriting || voices.isCleaning || lineUps.isListening || looks.isLooking || copies.isForWatching
  const gaveUp = new AbortController()
  const others: Record<string, readonly [begin: () => unknown, end: () => unknown]> = {
    "an export": [() => { isExporting = true; ahead.look() }, () => { isExporting = false; ahead.look() }],
    "words that are written down": [() => words.write(RECORDING, 0, "en"), () => words.stop(RECORDING, 0, "en")],
    "a voice that is cleaned": [() => voices.clean(RECORDING, 0, "Medium"), () => voices.stop(RECORDING, 0, "Medium")],
    "a camera that is lined up": [() => void lineUps.lineUp({ recording: "recording", track: 0, camera: "camera" }), () => lineUps.stop()],
    "an agent that waits for pictures": [() => void looks.look({ projectId: PROJECT }, [0], gaveUp.signal), () => gaveUp.abort()],
    "a copy to watch": [() => copies.prepare(RECORDING, "Play", 0), () => copies.leave("Play")],
  }

  ahead.begin(offerOf("abc"), PAGE)
  await asked([0, 1, 2])
  await draw(0)
  for (const [what, [begin, end]] of Object.entries(others)) {
    events = []
    await begin()
    await vi.waitFor(() => expect(lists(), what).toEqual([[]]))
    // The page still had one under way.
    expect(await ahead.take(OFFER, 1, pieces("late"), 0), what).toBe(false)
    await end()
    await vi.waitFor(() => expect(lists(), what).toEqual([[], [1, 2]]))
  }
  // A copy that the drawing itself needs keeps nobody from drawing.
  events = []
  await copies.prepare(RECORDING, "Full", 0)
  expect([copies.isForWatching, lists()]).toEqual([false, []])
  await copies.stop()
  expect([keptLetters(), faults]).toEqual(["a", []])
})

test("with less than 10 GB free nothing is made, and it goes on within a minute of when there is room again", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  freeBytes = ENOUGH_BYTES - 1
  ahead.begin(offerOf("abc"), PAGE)
  await ahead.makeWay()
  vi.advanceTimersByTime(60_000)
  await ahead.makeWay()
  expect(lists()).toEqual([])
  freeBytes = ENOUGH_BYTES
  vi.advanceTimersByTime(60_000)
  await asked([0, 1, 2])
  // It fills up while a stretch is drawn. What is whole stays.
  freeBytes = ENOUGH_BYTES - 1
  await draw(0)
  await asked([0, 1, 2], [])
  expect(keptLetters()).toBe("a")
  freeBytes = ENOUGH_BYTES
  vi.advanceTimersByTime(60_000)
  await asked([0, 1, 2], [], [1, 2])
})

test("an export begins only once no stretch is written here any more", async () => {
  ahead.begin(offerOf("ab"), PAGE)
  await asked([0, 1])
  expect(await ahead.take(OFFER, 0, pieces("half"), 0)).toBe(true)
  leaves = Promise.withResolvers()
  isBusy = () => true
  let hasWay = false
  const way = ahead.makeWay().then(() => { hasWay = true })
  await asked([0, 1], [])
  expect(hasWay).toBe(false)
  leaves.resolve(undefined)
  await way
  expect(keptLetters()).toBe("")
})

test("only the film that was offered last is made, for as long as its page is there and wants it", async () => {
  ahead.begin(offerOf("ab"), PAGE)
  await asked([0, 1])
  ahead.begin(offerOf("cd", NEXT_OFFER), OTHER_PAGE)
  await asked([0, 1], [], [0, 1])
  expect(events.map(([page, { exportId }]) => [page === PAGE, exportId])).toEqual([[true, OFFER], [true, OFFER], [false, NEXT_OFFER]])
  // What the first page still says is about nothing.
  expect(await ahead.drawn(OFFER, 0, false)).toBe(false)
  ahead.stop(OFFER)
  ahead.left(PAGE)
  await draw(0, NEXT_OFFER)
  ahead.left(OTHER_PAGE)
  await asked([0, 1], [], [0, 1], [])
  ahead.look()
  await ahead.makeWay()
  expect([lists().length, keptLetters()]).toEqual([4, "c"])
})

test("without a chip whole pictures are made, and it is given up when those fail too or when no more may be kept", async () => {
  ahead.begin(offerOf("ab"), PAGE)
  await asked([0, 1])
  expect(await ahead.drawn(OFFER, 0, false)).toBe(true)
  expect(events.at(-1)?.[1]).toMatchObject({ indexes: [0, 1], needsPictures: true })
  expect(await ahead.port(OFFER, 0)).toBeDefined()
  expect(wholePictures).toMatchObject([{ frames: 60, bitsPerSecond: 8_000_000, givesWay: true }])
  expect(await ahead.drawn(OFFER, 0, true)).toBe(true)
  await vi.waitFor(() => expect(keptLetters()).toBe("a"))
  expect(await ahead.drawn(OFFER, 1, false)).toBe(true)
  await vi.waitFor(() => expect(faults).toHaveLength(1))
  expect(await ahead.drawn(OFFER, 1, false)).toBe(false)

  hasPlace = false
  ahead.begin(offerOf("bc", NEXT_OFFER), PAGE)
  await vi.waitFor(() => expect(events.at(-1)?.[1]).toMatchObject({ exportId: NEXT_OFFER, indexes: [0, 1] }))
  await draw(0, NEXT_OFFER)
  await vi.waitFor(() => expect(events.at(-1)?.[1]).toMatchObject({ exportId: NEXT_OFFER, indexes: [] }))
  await ahead.makeWay()
  expect([disk.has("b"), faults.length]).toEqual([false, 1])
})

test("pictures that a recording has as they should be aren't made", async () => {
  sources = new Map([["recording", { path: "recording.mov", fingerprint: "f".repeat(64), index: "index", sets: "sets", encoder: "x264", bytes: new Uint32Array(600) }]])
  const offer = offerOf("abc")
  ahead.begin({ ...offer, stretches: offer.stretches.map((stretch, index) => index === 1 ? { ...stretch, copied: { recording: "recording", fromPicture: 60 } } : stretch) }, PAGE)
  await asked([0, 2])
})
