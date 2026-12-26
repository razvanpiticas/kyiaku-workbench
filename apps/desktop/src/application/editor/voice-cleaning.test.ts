import type { CleaningStrength, VoiceState } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { RecordingFile } from "./file-kinds.ts"
import { VoiceCleaning } from "./voice-cleaning.ts"

const recording: RecordingFile = {
  id: "id-1", kind: "Recording", name: "week.mkv", path: "/videos/week.mkv", changedAtMs: 1,
  facts: {
    fingerprint: "a".repeat(64), sizeBytes: 1, lengthMs: 60_000, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false,
    soundTracks: [{ index: 0, name: "Microphone" }, { index: 1, name: "Computer sound" }],
  },
}
const keyOf = (strength: CleaningStrength) => `${"a".repeat(64)}:0:${strength}`
const running = (strength: CleaningStrength, percent = 0) => ({ key: keyOf(strength), percent, isDone: false, isRunning: true })
const ended = (strength: CleaningStrength) => ({ key: keyOf(strength), percent: 0, isDone: false, isRunning: false })
const done = (strength: CleaningStrength) => ({ key: keyOf(strength), percent: 100, isDone: true, isRunning: false })

/** One voice that is made: the test says how far it is and how it ends. */
interface Making {
  readonly strength: CleaningStrength
  readonly reach: (share: number) => void
  readonly end: (error?: Error) => void
}

/** The strengths that are on the disk. */
let kept: Set<CleaningStrength>
let making: Making[]
const tell = vi.fn<(event: { readonly state: VoiceState }) => void>()
const failed = vi.fn()
const told = () => tell.mock.calls.map(([{ state }]) => state)

function open(): VoiceCleaning {
  return new VoiceCleaning({
    voices: {
      voiceName: (track, strength) => `${track}-${strength}`,
      voice: (_recording, _track, strength) => Promise.resolve(kept.has(strength) ? `voice-${strength}` : undefined),
      makeVoice: (_recording, _track, strength, reach, signal) => new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason as Error))
        making.push({ strength, reach, end: error => {
          if (error) reject(error)
          else {
            kept.add(strength)
            resolve()
          }
        } })
      }),
    },
    tell, failed, changed: () => undefined,
  })
}

const theMaking = (at: number) => vi.waitFor(() => {
  const found = making[at]
  if (!found) throw new Error(`Nothing is cleaned for the ${at + 1}. time yet`)
  return found
})

beforeEach(() => {
  kept = new Set()
  making = []
  tell.mockClear()
  failed.mockClear()
})
afterEach(() => { vi.useRealTimers() })

test("voices are cleaned one after another, one that is stopped lets the next begin, and one that is done stays", async () => {
  const cleaning = open()
  expect(await cleaning.clean(recording, 0, "Medium")).toEqual(running("Medium"))
  await cleaning.clean(recording, 0, "Medium")
  await cleaning.clean(recording, 0, "Light")
  await cleaning.clean(recording, 0, "Strong")
  const first = await theMaking(0)
  first.reach(0.434)
  first.reach(0.438)
  expect(told()).toEqual([running("Medium"), running("Light"), running("Strong"), running("Medium", 43)])
  expect(await cleaning.stop(recording, 0, "Light")).toEqual(ended("Light"))
  expect(await cleaning.stop(recording, 0, "Medium")).toEqual(ended("Medium"))
  first.reach(0.5)
  const second = await theMaking(1)
  expect(second.strength).toBe("Strong")
  second.reach(1)
  expect(tell).toHaveBeenLastCalledWith({ kind: "voice", state: running("Strong", 99) })
  second.end()
  await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith({ kind: "voice", state: done("Strong") }))
  expect(await cleaning.clean(recording, 0, "Strong")).toEqual(done("Strong"))
  expect(making).toHaveLength(2)
  expect(failed).not.toHaveBeenCalled()
  await expect(cleaning.clean(recording, 7, "Light")).rejects.toThrow("no such sound")
})

test("what Workbench's end broke off is begun again, and so is what failed", async () => {
  const before = open()
  await before.clean(recording, 0, "Medium")
  await theMaking(0)
  await before.stopAll()
  expect(told()).toEqual([running("Medium"), ended("Medium")])

  const next = open()
  expect(await next.clean(recording, 0, "Medium")).toEqual(running("Medium"))
  ;(await theMaking(1)).end(new Error("no more memory"))
  await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith({ kind: "voice", state: ended("Medium") }))
  expect(failed).toHaveBeenCalledOnce()
  expect(await next.clean(recording, 0, "Medium")).toEqual(running("Medium"))
  await theMaking(2)
})

test("an export gets the voice it waits for although nobody else wants it, and leaves it to the page when it ends", async () => {
  const cleaning = open()
  await cleaning.clean(recording, 0, "Medium")
  const waiting = cleaning.whenDone(recording, 0, "Medium", new AbortController().signal)
  const cancelled = new AbortController()
  const gone = expect(cleaning.whenDone(recording, 0, "Medium", cancelled.signal)).rejects.toThrow("cancelled")
  const { end } = await theMaking(0)
  cancelled.abort(new Error("cancelled"))
  await gone
  expect(await cleaning.stop(recording, 0, "Medium")).toEqual(running("Medium"))
  end()
  expect(await waiting).toBe("voice-Medium")
  expect(making).toHaveLength(1)

  // Nobody wants this one but the export.
  const last = new AbortController()
  const alone = expect(cleaning.whenDone(recording, 0, "Light", last.signal)).rejects.toThrow("cancelled")
  await theMaking(1)
  last.abort(new Error("cancelled"))
  await alone
  expect(tell).toHaveBeenLastCalledWith({ kind: "voice", state: ended("Light") })
})

test("a voice that an export needs goes on while its pictures are drawn, whatever the page wants meanwhile, and ends with the export", async () => {
  const cleaning = open()
  await cleaning.clean(recording, 0, "Medium")
  const letGo = cleaning.hold(recording, 0, "Medium")
  const { end } = await theMaking(0)
  expect(await cleaning.stop(recording, 0, "Medium")).toEqual(running("Medium"))
  await cleaning.clean(recording, 0, "Strong")
  end()
  await theMaking(1)
  letGo()
  expect(told()).toEqual([running("Medium"), running("Strong"), done("Medium")])

  // The page wanted this one no more before the export began.
  const letGoOfLight = cleaning.hold(recording, 0, "Light")
  await vi.waitFor(() => expect(told().at(-1)).toEqual(running("Light")))
  letGoOfLight()
  expect(told().at(-1)).toEqual(ended("Light"))
})

test("a page that reads a voice is held for a while and then told to ask again, and hears that there is none when nobody cleans it", async () => {
  vi.useFakeTimers()
  const cleaning = open()
  expect(await cleaning.read(recording, 0, "Light")).toBeUndefined()
  await cleaning.clean(recording, 0, "Light")
  const early = cleaning.read(recording, 0, "Light")
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await early).toBe("NotYet")
  const late = cleaning.read(recording, 0, "Light")
  making[0]?.end()
  expect(await late).toBe("voice-Light")
})
