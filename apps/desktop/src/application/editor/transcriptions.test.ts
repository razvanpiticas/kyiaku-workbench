import type { HeardPart } from "@workbench/contracts"
import { beforeEach, expect, test, vi } from "vitest"

import type { RecordingFile, SoundFile } from "./file-kinds.ts"
import { Transcriptions } from "./transcriptions.ts"
import type { ListenJob } from "./video-engine.ts"

const LENGTH_MS = 660_000
const ENDS_MS = [60_000, 360_000, LENGTH_MS]
const recording: RecordingFile = {
  id: "id-1", kind: "Recording", name: "week.mkv", path: "/videos/week.mkv", changedAtMs: 1,
  facts: {
    fingerprint: "a".repeat(64), sizeBytes: 1, lengthMs: LENGTH_MS, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false,
    soundTracks: [{ index: 0, name: "Microphone" }, { index: 1, name: "Computer sound" }],
  },
}
const part = (at: number, language = "de"): HeardPart => ({
  part: at, fromMs: ENDS_MS[at - 1] ?? 0, toMs: ENDS_MS[at] ?? 0, language, words: [{ text: `word-${at}`, startMs: 0, endMs: 1, sentence: 0 }], pauses: [], isLast: at === ENDS_MS.length - 1,
})

/** One job of the engine: the test says when a part is heard and how it ends. */
interface Listening {
  readonly job: ListenJob
  readonly hear: (part: HeardPart) => void
  readonly end: (error?: Error) => void
}

let kept: Map<string, readonly HeardPart[]>
let listening: Listening[]
const tell = vi.fn()
const failed = vi.fn()
const rested = vi.fn()

function open(): Transcriptions {
  const nameOf = ({ track, language }: { readonly track: number, readonly language: string }) => `${track}-${language}`
  return new Transcriptions({
    engine: { listen: (job, hear, signal) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error))
      listening.push({ job, hear, end: error => error ? reject(error) : resolve() })
    }) },
    sounds: { sound: () => Promise.resolve({ heard: "sound", levels: "levels" }), dropSound: () => Promise.resolve() },
    words: { read: spoken => Promise.resolve(kept.get(nameOf(spoken)) ?? []), write: (spoken, parts) => { kept.set(nameOf(spoken), parts); return Promise.resolve() } },
    tell, failed, rested, began: () => undefined,
  })
}

const theListening = (at: number) => vi.waitFor(() => {
  const found = listening[at]
  if (!found) throw new Error(`Nothing listens for the ${at + 1}. time yet`)
  return found
})

beforeEach(() => {
  kept = new Map()
  listening = []
  tell.mockClear()
  failed.mockClear()
  rested.mockClear()
})

test("a voice on its own keeps the time when a word is said as well as where a cut can begin", async () => {
  const sound: SoundFile = {
    id: "voice", kind: "Sound", name: "voice.wav", path: "/video/voice.wav", changedAtMs: 1,
    facts: { fingerprint: "b".repeat(64), lengthMs: 60000, sizeBytes: 120, soundTracks: [{ index: 0, name: null }] },
  }
  const words = open()
  const { key } = await words.write(sound, 0, "auto")
  expect(key).toBe(sound.facts.fingerprint + ":0:auto")
  const heard = await theListening(0)
  expect(heard.job.lengthMs).toBe(sound.facts.lengthMs)
  const first = { ...part(0), words: [{ text: "One", startMs: 100, saidMs: 200, endMs: 450, sentence: 0 }], isLast: true }
  heard.hear(first)
  heard.end()
  await vi.waitFor(() => expect(rested).toHaveBeenCalledOnce())
  expect(await words.read(key, -1)).toEqual([first])
  expect(await words.stop(sound, 0, "auto")).toMatchObject({ isWriting: false, writtenMs: 60000 })
})

test("every part is kept and told as it comes, and what stopped goes on after the last one in the language that was heard", async () => {
  const first = open()
  const { key, ...begun } = await first.write(recording, 0, "auto")
  expect(begun).toEqual({ writtenMs: 0, lengthMs: LENGTH_MS, isWriting: true })
  const heard = await theListening(0)
  expect(heard.job).toMatchObject({ language: "auto", after: -1 })
  heard.hear(part(0))
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith({ kind: "words", key, writtenMs: 60_000, part: part(0) }))
  await first.stopAll()
  expect(tell).toHaveBeenLastCalledWith({ kind: "words", key, writtenMs: 60_000, part: null })

  const next = open()
  expect(await next.read(key, -1)).toEqual([part(0)])
  expect(await next.write(recording, 0, "auto")).toEqual({ key, writtenMs: 60_000, lengthMs: LENGTH_MS, isWriting: true })
  const again = await theListening(1)
  expect(again.job).toMatchObject({ language: "de", after: 0 })
  again.hear(part(1))
  again.hear(part(2))
  again.end()
  await vi.waitFor(async () => expect(await next.write(recording, 0, "auto")).toMatchObject({ writtenMs: LENGTH_MS, isWriting: false }))
  expect(await next.read(key, 0)).toEqual([part(1), part(2)])
  expect(listening).toHaveLength(2)
  expect(failed).not.toHaveBeenCalled()
})

test("each sound and each language has words of its own, one is written after the other, and a stopped one lets the next begin", async () => {
  const words = open()
  await words.write(recording, 1, "auto")
  await words.write(recording, 1, "auto")
  await words.write(recording, 0, "de")
  await words.write(recording, 0, "en")
  await theListening(0)
  expect(await words.stop(recording, 0, "de")).toMatchObject({ isWriting: false })
  expect(await words.stop(recording, 1, "auto")).toMatchObject({ isWriting: false })
  const { job, hear, end } = await theListening(1)
  expect(job.language).toBe("en")
  expect(rested).not.toHaveBeenCalled()
  hear(part(0, "en"))
  end(new Error("no more memory"))
  // The page hears that nothing more comes. Of what it stopped itself it hears nothing.
  await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(expect.objectContaining({ writtenMs: 60_000, part: null })))
  await vi.waitFor(() => expect(rested).toHaveBeenCalledOnce())
  expect(tell).toHaveBeenCalledTimes(2)
  expect(failed).toHaveBeenCalledTimes(1)
  expect([...kept.keys()]).toEqual(["0-en"])
  expect(listening).toHaveLength(2)
  await expect(words.write(recording, 7, "auto")).rejects.toThrow("no such sound")
  await expect(words.read("../../files", -1)).rejects.toThrow("names no sound")
})
