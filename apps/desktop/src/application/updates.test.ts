import type { Bundles, Release, Update } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { CHECK_INTERVAL_MS, UpdateFailure, Updates } from "./updates.ts"

const release = (version: string): Release => ({
  version, os: "linux", arch: "x64", url: `https://release.test/${version}.tar.gz`, digest: "0".repeat(64), size: 1, unpacked: 1, signature: "", protocol: 1,
})

/** A release host and a versions folder that are plain values. */
function computer(known: Omit<Bundles, "schema"> = {}) {
  const pc = {
    known,
    latest: release("0.2.0"),
    unreachable: undefined as Error | undefined,
    broken: undefined as Error | undefined,
    stuck: undefined as Error | undefined,
    /** Refuses to save every record from this one on. */
    full: undefined as { readonly from: string, readonly error: Error } | undefined,
    /** Versions whose files lie on the disk. */
    files: new Set<string>(),
    /** Keeps the release list waiting until it settles. */
    answer: undefined as Promise<void> | undefined,
    downloads: [] as string[],
    failures: [] as unknown[],
    shown: [] as Update[],
    /** Keeps a download running until it is called. */
    finish: undefined as (() => void) | undefined,
    slow: false,
  }
  const updates = new Updates({
    version: "0.1.0",
    publish: ({ update }) => { if (update) pc.shown.push(update) },
    failed: (_step, error) => pc.failures.push(error),
    source: {
      latest: async () => {
        await pc.answer
        if (pc.unreachable) throw pc.unreachable
        return pc.latest
      },
      prepare: async ({ version }, onProgress, signal) => {
        pc.downloads.push(version)
        pc.files.add(version)
        onProgress(0.501)
        onProgress(0.504)
        if (pc.slow) {
          await new Promise<void>((resolve, reject) => {
            pc.finish = resolve
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
          })
        }
        if (pc.broken) throw pc.broken
      },
    },
    store: {
      change: transition => {
        const next = transition(pc.known)
        if (pc.full && next.failed?.problem === pc.full.from) return Promise.reject(pc.full.error)
        return Promise.resolve(pc.known = next)
      },
      tidy: () => pc.stuck ? Promise.reject(pc.stuck) : Promise.resolve(),
      discard: version => {
        if (pc.stuck) return Promise.reject(pc.stuck)
        pc.files.delete(version)
        return Promise.resolve()
      },
    },
  })
  return { pc, updates, statuses: () => pc.shown.map(({ status }) => status) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test("a newer release is downloaded by itself and waits for a restart", async () => {
  const { pc, updates, statuses } = computer()
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  expect(statuses()).toEqual(["checking", "downloading", "downloading", "ready"])
  expect(pc.shown[2]).toMatchObject({ progress: 0.5 })
  expect(pc.known).toEqual({ next: "0.2.0" })
  expect(updates.state).toEqual({ type: "update", version: "0.1.0", update: { status: "ready", version: "0.2.0" } })

  // Looking again downloads nothing twice.
  await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
  expect(pc.downloads).toEqual(["0.2.0"])
  expect(updates.state.update?.status).toBe("ready")
  await updates.dispose()
})

test.each(["0.1.0", "0.0.9"])("release %s is never installed over 0.1.0", async version => {
  const { pc, updates } = computer()
  pc.latest = release(version)
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "current" })
  expect(pc.downloads).toEqual([])
})

test.each([
  ["interrupted", "The download was interrupted."],
  ["unverified", "The download isn’t a verified Workbench release, so it wasn’t used."],
  ["space", "There isn’t enough free disk space for the update."],
  ["refused", "This computer didn’t let Workbench save the update."],
  ["start", "0.2.0 didn’t start, so 0.1.0 was kept."],
] as const)("a download that is %s fails with its reason, and Retry fetches it again", async (problem, reason) => {
  const { pc, updates } = computer()
  pc.broken = new UpdateFailure(problem, "detail")
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "failed", version: "0.2.0", failure: expect.objectContaining({ reason, recovery: "retry" }) })
  expect(pc.known).toEqual({ failed: { version: "0.2.0", problem } })
  expect([...pc.files]).toEqual([])
  pc.broken = undefined
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "ready", version: "0.2.0" })
  expect([...pc.files]).toEqual(["0.2.0"])
  expect(pc.known).toEqual({ next: "0.2.0" })
})

test.each(["interrupted", "space"])("a disk too full for the record %s still tells the member why", async from => {
  const { pc, updates } = computer()
  pc.full = { from, error: new UpdateFailure("space", "The update couldn't be prepared") }
  pc.broken = new UpdateFailure("space", "The update couldn't be prepared")
  await updates.retry()
  expect(updates.state.update).toMatchObject({ status: "failed", version: "0.2.0", failure: { reason: "There isn’t enough free disk space for the update." } })
})

test("a start that couldn't reach the newer proven version offers it at the next one and downloads nothing", async () => {
  const { pc, updates } = computer({ active: "0.2.0" })
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "ready", version: "0.2.0" })
  pc.unreachable = new UpdateFailure("interrupted", "detail")
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "ready", version: "0.2.0" })
  expect(pc.downloads).toEqual([])
  expect(pc.known).toEqual({ active: "0.2.0" })

  pc.unreachable = undefined
  pc.latest = release("0.3.0")
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "ready", version: "0.3.0" })
  expect(pc.known).toEqual({ active: "0.2.0", next: "0.3.0" })
})

test("files of a failed download that can't be removed don't hide why it failed", async () => {
  const { pc, updates } = computer()
  pc.stuck = new Error("EBUSY")
  pc.broken = new UpdateFailure("interrupted", "detail")
  await updates.retry()
  expect(updates.state.update).toMatchObject({ status: "failed", failure: { reason: "The download was interrupted." } })
  expect(pc.failures).toEqual([pc.stuck, pc.stuck, pc.broken])
})

test("an unexpected error is reported once and shown without its message", async () => {
  const { pc, updates } = computer()
  pc.broken = new Error("C:\\Users\\member")
  await updates.retry()
  expect(pc.failures).toEqual([pc.broken])
  expect(updates.state.update).toMatchObject({ status: "failed", failure: { reason: "The update couldn’t be prepared." } })
})

test("a version that failed waits for Retry, and a newer one doesn't", async () => {
  const { pc, updates } = computer({ failed: { version: "0.2.0", problem: "start" } })
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  expect(updates.state.update).toMatchObject({ status: "failed", version: "0.2.0" })
  expect(pc.downloads).toEqual([])
  pc.latest = release("0.3.0")
  await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
  expect(updates.state.update).toEqual({ status: "ready", version: "0.3.0" })
  await updates.dispose()
})

test("leaving during a download records it as interrupted", async () => {
  const { pc, updates, statuses } = computer()
  pc.slow = true
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  await updates.dispose()
  expect(pc.known).toEqual({ failed: { version: "0.2.0", problem: "interrupted" } })
  expect([...pc.files]).toEqual([])
  expect(statuses().at(-1)).toBe("downloading")
  expect(pc.failures).toEqual([])
})

test("Retry during a download joins it", async () => {
  const { pc, updates } = computer()
  pc.slow = true
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  const both = [updates.retry(), updates.retry()]
  pc.finish?.()
  await Promise.all(both)
  expect(pc.downloads).toEqual(["0.2.0"])
  await updates.dispose()
})

test("Retry while the first check still waits for the release list fetches the version that failed", async () => {
  const { pc, updates } = computer({ failed: { version: "0.2.0", problem: "interrupted" } })
  const { promise, resolve } = Promise.withResolvers<undefined>()
  pc.answer = promise
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  expect(updates.state.update?.status).toBe("failed")
  const retried = updates.retry()
  // The click shows at once.
  expect(updates.state.update).toEqual({ status: "checking" })
  resolve(undefined)
  await retried
  expect(pc.downloads).toEqual(["0.2.0"])
  expect(updates.state.update).toEqual({ status: "ready", version: "0.2.0" })

  // It counted once. The next failure waits for the member again.
  pc.known = { failed: { version: "0.2.0", problem: "start" } }
  await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
  expect(pc.downloads).toEqual(["0.2.0"])
  expect(updates.state.update?.status).toBe("failed")
  await updates.dispose()
})

test("files that can't be removed hold back neither the known failure nor the next release", async () => {
  const { pc, updates } = computer({ failed: { version: "0.2.0", problem: "start" } })
  pc.stuck = new Error("EBUSY")
  updates.watch()
  await vi.advanceTimersByTimeAsync(0)
  expect(pc.shown).toEqual([
    expect.objectContaining({ status: "failed", failure: expect.objectContaining({ reason: "0.2.0 didn’t start, so 0.1.0 was kept." }) }),
    expect.objectContaining({ status: "failed", failure: expect.objectContaining({ reason: "0.2.0 didn’t start, so 0.1.0 was kept." }) }),
  ])
  await updates.retry()
  expect(updates.state.update).toEqual({ status: "ready", version: "0.2.0" })
  expect(pc.failures).toEqual([pc.stuck, pc.stuck])
  await updates.dispose()
})

test("without a connection nothing is called broken, and what was known stays", async () => {
  const first = computer()
  first.pc.unreachable = new UpdateFailure("interrupted", "offline")
  await first.updates.retry()
  expect(first.updates.state.update).toEqual({ status: "unchecked" })

  const second = computer({ next: "0.2.0" })
  second.pc.unreachable = new UpdateFailure("interrupted", "offline")
  await second.updates.retry()
  expect(second.updates.state.update).toEqual({ status: "ready", version: "0.2.0" })
})

test("a release list that can't be verified is an update that failed", async () => {
  const { pc, updates } = computer()
  pc.unreachable = new UpdateFailure("unverified", "wrong key")
  await updates.retry()
  expect(updates.state.update).toMatchObject({ status: "failed", failure: { code: "invalid" } })
  expect(pc.known).toEqual({})
})
