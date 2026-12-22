import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { LOOK_INTERVAL_MS, MAX_FAILURES, Wake, type Program } from "./wake.ts"

const NOW = new Date("2026-12-23T01:00:20Z")
const run = vi.fn<Program["run"]>()
const next = vi.fn<() => Promise<Date | undefined>>()
const failed = vi.fn()
let wake: Wake

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  run.mockReset().mockResolvedValue()
  next.mockReset().mockResolvedValue(new Date("2026-12-23T01:00:00Z"))
  failed.mockReset()
  wake = new Wake({ times: { next }, program: { run }, now: () => new Date(), failed })
})
afterEach(() => vi.useRealTimers())

/** Looks, and lets the program that this started end. */
async function look(): Promise<void> {
  await wake.look()
  await vi.advanceTimersByTimeAsync(0)
}

test("starts Workbench once its time came, and not before", async () => {
  next.mockResolvedValue(new Date("2026-12-23T01:00:21Z"))
  await look()
  expect(run).not.toHaveBeenCalled()
  vi.setSystemTime(new Date("2026-12-23T01:00:21Z"))
  await look()
  expect(run).toHaveBeenCalledOnce()
})

test("starts nothing while no routine runs on this computer", async () => {
  next.mockResolvedValue(undefined)
  await look()
  expect(run).not.toHaveBeenCalled()
})

test("a time that can't be read at this moment is read at the next look, and the helper stays", async () => {
  next.mockRejectedValueOnce(new Error("EPERM"))
  await look()
  expect(run).not.toHaveBeenCalled()
  expect(failed).toHaveBeenCalledOnce()
  await look()
  expect(run).toHaveBeenCalledOnce()
})

test("never starts a second one while the first lives, however often its time is read again", async () => {
  const first = Promise.withResolvers<undefined>()
  run.mockReturnValueOnce(first.promise)
  await Promise.all([look(), look()])
  await look()
  expect(run).toHaveBeenCalledOnce()
  first.resolve(undefined)
  await vi.advanceTimersByTimeAsync(0)
  await look()
  expect(run).toHaveBeenCalledTimes(2)
})

test("looks at every interval until it is stopped, and leaves what it started alone", async () => {
  const stopped = new AbortController()
  const staying = wake.stay(stopped.signal)
  await vi.advanceTimersByTimeAsync(LOOK_INTERVAL_MS * 2)
  expect(run).toHaveBeenCalledTimes(3)
  stopped.abort()
  await staying
  await vi.advanceTimersByTimeAsync(LOOK_INTERVAL_MS * 2)
  expect(run).toHaveBeenCalledTimes(3)
})

test("a helper that can't start Workbench any more ends, so that the next one can", async () => {
  run.mockRejectedValue(new Error("no display"))
  const staying = wake.stay(new AbortController().signal)
  const ended = expect(staying).rejects.toThrow("can't be started any more")
  await vi.advanceTimersByTimeAsync(LOOK_INTERVAL_MS * MAX_FAILURES)
  await ended
  expect(run).toHaveBeenCalledTimes(MAX_FAILURES)
  expect(failed).toHaveBeenCalledTimes(MAX_FAILURES)
})

test("a start that works makes up for the failures before it", async () => {
  run.mockRejectedValueOnce(new Error("crashed")).mockRejectedValueOnce(new Error("crashed")).mockResolvedValueOnce().mockRejectedValueOnce(new Error("crashed"))
  for (let start = 1; start <= 5; start += 1) await look()
  expect(run).toHaveBeenCalledTimes(5)
})
