import type { LinkInput } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { AgentSight, needsPage } from "./agent-sight.ts"

const projectId = "0199f0d0-0000-7000-8000-000000000022"
const signal = new AbortController().signal
const input = { projectId, momentsMs: Array.from({ length: 50 }, (_, i) => i * 10), into: "local" }
const picture = () => new ReadableStream<Uint8Array>()
const moment = (atMs: number, picture: number) => ({ picture, atMs, scene: "Opening", words: "Hello", missing: [] })

function setup() {
  let id = 0
  const tell = vi.fn()
  const put = vi.fn((_path: string, _png: ReadableStream<Uint8Array>, _signal: AbortSignal) => Promise.resolve(true))
  const removed = vi.fn()
  const engine = { compare: vi.fn((jobs: unknown[]) => Promise.resolve(jobs.map(() => ({ mean: 0.1 })))), hear: vi.fn(() => Promise.resolve({ lufs: -19 })), lufs: vi.fn() }
  const sight = new AgentSight({
    tell, newId: () => String(++id), changed: vi.fn(), failed: vi.fn(), engine,
    recordings: { open: vi.fn() }, voices: { whenDone: vi.fn(), nameOf: vi.fn() },
    disk: {
      source: path => Promise.resolve(path),
      temporary: use => use("temporary").finally(removed),
      destination: (into, request, index) => Promise.resolve([into ?? "here", request, index].join("/")),
      put, thumbnail: () => Promise.resolve(Uint8Array.of(1)),
    },
  })
  return { sight, put, tell, engine, removed }
}

test("all pictures go to disk, up to ten are returned inline and no local path reaches the product", async () => {
  const { sight, tell, put } = setup()
  const result = sight.inspect({ action: "see_video", input }, signal)
  expect(tell).toHaveBeenCalledWith({ kind: "agentSight", projectId, request: "1", momentsMs: input.momentsMs })
  const moments = input.momentsMs.map(moment)
  for (const { picture: index } of moments) expect(await sight.take("1", index, picture())).toBe(true)
  expect(await sight.take("1", 0, picture())).toBe(false)
  expect(put).toHaveBeenCalledTimes(50)
  expect(sight.done({ request: "1", moments })).toBe(true)
  const answer = await result
  expect(answer).toMatchObject({ ok: true, value: { report: { moments: moments.map(({ picture, ...rest }) => ({ ...rest, file: "local/1/" + picture })) } } })
  expect(answer.ok && answer.value.pngs).toHaveLength(10)
  expect(await sight.take("1", 0, picture())).toBe(false)
  expect(sight.done({ request: "1", moments })).toBe(false)
})

test("a new page gets a fresh request, and the same picture may stand for several moments of a sheet", async () => {
  const { sight, tell } = setup()
  const result = sight.inspect({ action: "see_video", input: { ...input, asSheet: true } }, signal)
  sight.pageCame()
  expect(tell).toHaveBeenLastCalledWith(expect.objectContaining({ request: "2" }))
  expect(await sight.take("1", 0, picture())).toBe(false)
  expect(await sight.take("2", 0, picture())).toBe(true)
  sight.done({ request: "2", moments: [moment(0, 0), moment(10, 0)] })
  const answer = await result
  expect(answer.ok && answer.value.pngs).toHaveLength(1)
  expect(sight.isLooking).toBe(false)
})

test("a check separates what was meant from what needs attention and accepts a thumbnail", async () => {
  const { sight } = setup()
  const result = sight.inspect({ action: "check_video", input: { projectId } }, signal)
  const findings: LinkInput<"sight.done">["findings"] = [true, false].map(isMeant => ({
    kind: "Empty", place: null, elementId: null, scene: null, fromMs: 0, toMs: 800, words: "No picture.", isMeant, picture: 0,
  }))
  await sight.take("1", 0, picture())
  sight.done({ request: "1", findings })
  expect(await result).toMatchObject({ ok: true, value: { report: {
    meant: [{ file: "here/1/0", isMeant: true }], findings: [{ file: "here/1/0", isMeant: false }],
  } } })
})

test("the agent can compare and hear local files without sending their names to the page", async () => {
  const { sight, tell, engine } = setup()
  const comparison = { action: "compare_pictures" as const, input: { one: { picture: "frame.png" }, other: { video: "video.mp4", momentsMs: [20, 40] } } }
  expect(needsPage(comparison)).toBe(false)
  expect(await sight.inspect(comparison, signal)).toMatchObject({ ok: true, value: { report: { pairs: [{ mean: 0.1 }, { mean: 0.1 }] } } })
  expect(engine.compare).toHaveBeenCalledTimes(1)
  expect(engine.compare.mock.calls[0]?.[0]).toHaveLength(2)
  expect(await sight.inspect({ action: "hear_video", input: { file: "voice.wav" } }, signal)).toMatchObject({ ok: true, value: { report: { lufs: -19 } } })
  expect(tell).not.toHaveBeenCalled()
})

test("a cancelled, failed or incomplete request never reports a missing picture as saved", async () => {
  const { sight } = setup()
  const stop = new AbortController()
  const first = sight.inspect({ action: "see_video", input }, stop.signal)
  stop.abort()
  expect(await first).toMatchObject({ ok: false })
  expect(sight.isLooking).toBe(false)
  const second = sight.inspect({ action: "see_video", input }, signal)
  sight.failed({ request: "2", why: "Missing file." })
  expect(await second).toMatchObject({ ok: false, error: { reason: "Missing file." } })
  const third = sight.inspect({ action: "see_video", input }, signal)
  sight.done({ request: "3", moments: [moment(0, 0)] })
  expect(await third).toMatchObject({ ok: false })
})

test("comparison draws only the project side in a temporary folder, then keeps just the result", async () => {
  const { sight, engine, removed } = setup()
  const input = { one: { projectId, momentsMs: [100] }, other: { picture: "given.png" }, into: "results" }
  const answer = sight.inspect({ action: "compare_pictures", input }, signal)
  expect(await sight.take("2", 0, picture())).toBe(true)
  expect(removed).not.toHaveBeenCalled()
  sight.done({ request: "2", moments: [moment(100, 0)] })
  expect(await answer).toMatchObject({ ok: true, value: { report: { pairs: [{ file: "results/3/0" }] } } })
  expect(engine.compare).toHaveBeenCalledWith([{ one: { path: "temporary/2/0" }, other: { path: "given.png" }, file: "results/3/0" }], signal)
  expect(removed).toHaveBeenCalledOnce()
})

test("a stopped comparison closes an unfinished upload before removing its folder", async () => {
  const { sight, put, removed } = setup()
  const stop = new AbortController()
  const began = Promise.withResolvers<undefined>()
  put.mockImplementationOnce((_path, _png, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => {
      expect(removed).not.toHaveBeenCalled()
      resolve(false)
    })
    began.resolve(undefined)
  }))
  const input = { one: { projectId, momentsMs: [100] }, other: { picture: "given.png" } }
  const answer = sight.inspect({ action: "compare_pictures", input }, stop.signal)
  const upload = sight.take("2", 0, picture())
  await began.promise
  stop.abort()
  expect(await upload).toBe(false)
  expect(await answer).toMatchObject({ ok: false })
  expect(removed).toHaveBeenCalledOnce()
})
