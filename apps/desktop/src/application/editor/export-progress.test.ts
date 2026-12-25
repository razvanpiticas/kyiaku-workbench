import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ExportProgress } from "./export-progress.ts"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test("the time left goes down between two shares, is not known while the export stands still, and doesn't count that time later", async () => {
  const tell = vi.fn<(percentDone: number, secondsLeft: number | null) => void>()
  const progress = new ExportProgress(tell)
  for (const share of [10, 20]) {
    vi.advanceTimersByTime(10_000)
    progress.reached(share)
  }
  expect(tell).toHaveBeenLastCalledWith(20, 80)
  vi.advanceTimersByTime(6_000)
  expect(tell).toHaveBeenLastCalledWith(20, 74)

  // The site shows a page that draws nothing.
  vi.advanceTimersByTime(600_000)
  expect(tell).toHaveBeenLastCalledWith(20, null)
  progress.reached(30)
  expect(tell).toHaveBeenLastCalledWith(30, 70)

  // A voice that is still being cleaned: that time counts for nothing.
  const cleaned = Promise.withResolvers<undefined>()
  const waiting = progress.waitFor(cleaned.promise)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(tell).toHaveBeenLastCalledWith(30, null)
  cleaned.resolve(undefined)
  await waiting
  vi.advanceTimersByTime(1_000)
  expect(tell).toHaveBeenLastCalledWith(30, 69)
  expect(progress.seconds - progress.workSeconds).toBe(60)
  progress.end()
})
