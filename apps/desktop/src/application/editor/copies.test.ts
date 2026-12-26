import { beforeEach, expect, test, vi } from "vitest"

import { Copies } from "./copies.ts"
import type { RecordingFile } from "./file-kinds.ts"
import { FullDisk, type CopyJob } from "./video-engine.ts"

const PARTS = 60
const recording = (id: string): RecordingFile => ({
  id, kind: "Recording", name: `${id}.mov`, path: `/videos/${id}.mov`, changedAtMs: 1,
  facts: { fingerprint: id.repeat(64), sizeBytes: 1, lengthMs: PARTS * 4000, width: 3840, height: 2160, frameRate: 60, rotation: 0, isHdr: true, isCutOff: false, soundTracks: [] },
})
const [A, B] = [recording("a"), recording("b")]

/** One run of the engine: the test says when a part is made and how the run ends. */
interface Run {
  readonly job: CopyJob
  readonly make: (parts: number) => void
  readonly fail: (error: Error) => void
  readonly signal: AbortSignal
}

let runs: Run[]
let isWriting: boolean
let copies: Copies
const tell = vi.fn()

beforeEach(() => {
  runs = []
  isWriting = false
  tell.mockClear()
  copies = new Copies({
    engine: { copy: (job, onPart, signal) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error))
      let next = job.fromPart
      runs.push({ job, signal, fail: reject, make: parts => {
        for (let made = 0; made < parts && next < job.untilPart && !signal.aborted; made += 1) onPart(next++)
        if (next === job.untilPart) resolve()
      } })
    }) },
    folders: { folder: ({ id }, kind) => Promise.resolve(`${id}-${kind}`), made: () => Promise.resolve([]), fileOf: (folder, part) => `${folder}/${part}`, trim: () => Promise.resolve() },
    tell, isWriting: () => isWriting, changed: () => undefined, failed: () => undefined,
  })
})

const theRun = (at: number) => vi.waitFor(() => {
  const found = runs[at]
  if (!found) throw new Error(`The ${at + 1}. run hasn't begun yet`)
  return found
})
/** Lets everything that is under way come to rest. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test("a copy that nobody needs any more stops, keeps its parts, and goes on from there when it is needed again", async () => {
  await copies.prepare(A, "Play", 0)
  const first = await theRun(0)
  first.make(3)
  copies.leave("Play", B.id)
  expect(first.signal.aborted).toBe(false)
  copies.leave("Play", A.id)
  await settled()
  expect(first.signal.aborted).toBe(true)
  expect(runs).toHaveLength(1)

  await copies.prepare(A, "Play", 0)
  expect((await theRun(1)).job).toMatchObject({ fromPart: 3, untilPart: PARTS })
})

test("while words are written down only the next minute is made, and more once it is watched or the words are done", async () => {
  isWriting = true
  await copies.prepare(A, "Play", 0)
  const first = await theRun(0)
  first.make(PARTS)
  await settled()
  expect(tell).toHaveBeenCalledTimes(15)
  expect(first.signal.aborted).toBe(true)
  expect(first.job.givesWay).toBe(true)
  await copies.part(A, "Play", 5)
  await settled()
  expect(runs).toHaveLength(1)

  // Fewer than eight parts are left ahead of this one.
  await copies.part(A, "Play", 8)
  expect((await theRun(1)).job.fromPart).toBe(15)
  runs[1]?.make(PARTS)
  await settled()
  expect(tell).toHaveBeenCalledTimes(23)

  isWriting = false
  copies.goOn()
  const last = await theRun(2)
  expect(last.job).toMatchObject({ fromPart: 23, untilPart: PARTS })
  last.make(PARTS)
  await settled()
  expect(tell).toHaveBeenCalledTimes(PARTS)
})

test("a part that the page waits for is not made behind the other programs", async () => {
  await copies.prepare(A, "Play", 0)
  const inAdvance = await theRun(0)
  const waiting = copies.part(A, "Play", 0)
  const awaited = await theRun(1)
  expect([inAdvance.job.givesWay, inAdvance.signal.aborted, awaited.job.givesWay]).toEqual([true, true, false])
  awaited.make(1)
  expect(await waiting).toBe("a-Play/0")
})

test("whoever waits for a part hears that the disk is full, and the next one who asks begins anew", async () => {
  const waiting = copies.part(A, "Play", 0)
  const isRefused = expect(waiting).rejects.toThrow(FullDisk)
  ;(await theRun(0)).fail(new FullDisk("full"))
  await isRefused
  const again = copies.part(A, "Play", 0)
  ;(await theRun(1)).make(1)
  expect(await again).toBe("a-Play/0")
})
