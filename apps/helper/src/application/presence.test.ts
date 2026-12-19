import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { CHECK_IN_INTERVAL_MS, Presence } from "./presence.ts"

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-19T10:00:00.000Z") }))
afterEach(() => vi.useRealTimers())

function helper(beat = vi.fn<(at: Date) => Promise<void>>(() => Promise.resolve())) {
  return { beat, presence: new Presence({ deviceId: "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11", version: "0.1.0", heartbeat: { beat }, now: () => new Date() }) }
}

test("it checks in at once and every 30 seconds until it is stopped", async () => {
  const { beat, presence } = helper()
  const stopped = new AbortController()
  const stay = presence.stay(stopped.signal)
  await vi.advanceTimersByTimeAsync(CHECK_IN_INTERVAL_MS * 2)
  expect(beat.mock.calls.map(([at]) => at.toISOString())).toEqual(["2026-12-19T10:00:00.000Z", "2026-12-19T10:00:30.000Z", "2026-12-19T10:01:00.000Z"])
  stopped.abort()
  await stay
  await vi.advanceTimersByTimeAsync(CHECK_IN_INTERVAL_MS * 2)
  expect(beat).toHaveBeenCalledTimes(3)
})

test("a check-in that can't be recorded ends it", async () => {
  const { beat, presence } = helper()
  const stay = presence.stay(new AbortController().signal)
  const ended = expect(stay).rejects.toThrow("folder is gone")
  await vi.advanceTimersByTimeAsync(0)
  beat.mockRejectedValueOnce(new Error("folder is gone"))
  await vi.advanceTimersByTimeAsync(CHECK_IN_INTERVAL_MS)
  await ended
  await vi.advanceTimersByTimeAsync(CHECK_IN_INTERVAL_MS)
  expect(beat).toHaveBeenCalledTimes(2)
})
