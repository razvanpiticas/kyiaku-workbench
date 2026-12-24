import type { SignedVideoTools, ToolsState } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { UpdateFailure } from "../updates.ts"
import { PROGRESS_INTERVAL_MS, VideoTools, type InstalledTools, type ToolsSource } from "./video-tools.ts"

const SIZE = 640
const UNPACKED = 900
const offered: SignedVideoTools = {
  kind: "video-tools", version: "1.1.0", os: "win32", arch: "x64", url: "https://release.test/video-tools.zip",
  digest: "0".repeat(64), size: SIZE, unpacked: UNPACKED, signature: "",
}

/** A folder and a network that do what the test says, and nothing by themselves. */
class Stand implements ToolsSource {
  readonly offered = offered
  whole: InstalledTools | undefined
  /** What a try that broke off left there. */
  hasParts = false
  isInUse = false
  /** The folder lost its version, and a scanner still holds a file of it. */
  isLeftBehind = false
  /** What happens in the middle of a removal. */
  meanwhile = () => undefined
  downloads = 0
  arrive: (bytes: number) => void = () => { throw new Error("Nothing is downloaded") }
  finish: () => void = () => { throw new Error("Nothing is downloaded") }
  fail: (error: unknown) => void = () => { throw new Error("Nothing is downloaded") }

  installed() { return Promise.resolve(this.whole) }

  tidy() {
    this.hasParts = false
    return Promise.resolve()
  }

  async fetch(onBytes: (bytes: number) => void, signal: AbortSignal) {
    this.downloads += 1
    this.hasParts = true
    const { promise, resolve, reject } = Promise.withResolvers<undefined>()
    this.arrive = onBytes
    this.finish = () => resolve(undefined)
    this.fail = reject
    signal.addEventListener("abort", () => reject(signal.reason as Error))
    await promise.catch((error: unknown) => {
      this.hasParts = false
      throw error
    })
    this.whole = { version: offered.version, bytes: UNPACKED }
  }

  remove() {
    this.meanwhile()
    if (this.isInUse) return Promise.reject(Object.assign(new Error("busy"), { code: "EPERM" }))
    this.whole = undefined
    return this.isLeftBehind ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : Promise.resolve()
  }
}

let source: Stand
let heard: ToolsState[]
let failed: string[]
let isNeeded: boolean
const open = () => VideoTools.open({ source, isNeeded: () => isNeeded, changed: state => heard.push(state), failed: step => failed.push(step) })
const nothing: ToolsState = { status: "NotInstalled", installed: null, offered: "1.1.0", downloadBytes: SIZE, installedBytes: 0, downloadedBytes: 0, missingBytes: 0 }

beforeEach(() => {
  vi.useFakeTimers()
  source = new Stand()
  heard = []
  failed = []
  isNeeded = false
})
afterEach(() => { vi.useRealTimers() })

test("a download says how far it is, at most four times a second, then that it is checked, then that it is there", async () => {
  const tools = await open()
  expect(tools.state).toEqual(nothing)
  expect(tools.install()).toEqual({ ...nothing, status: "Downloading" })
  // A second press, and a second window, join the same download.
  expect(tools.install().status).toBe("Downloading")
  expect(source.downloads).toBe(1)
  for (const bytes of [100, 200, 300]) source.arrive(bytes)
  vi.advanceTimersByTime(PROGRESS_INTERVAL_MS)
  source.arrive(400)
  source.arrive(SIZE)
  source.finish()
  await vi.waitFor(() => expect(tools.isDownloading).toBe(false))
  const installed = { ...nothing, status: "Installed", installed: "1.1.0", installedBytes: UNPACKED }
  expect(heard).toEqual([
    { ...nothing, status: "Downloading" },
    { ...nothing, status: "Downloading", downloadedBytes: 400 },
    { ...nothing, status: "Checking", downloadedBytes: SIZE },
    installed,
  ])
  expect(tools.install()).toEqual(installed)
  expect(source.downloads).toBe(1)
})

test("a stopped download answers once nothing of it is left, and can begin again", async () => {
  const tools = await open()
  tools.install()
  source.arrive(300)
  expect(await tools.stop()).toEqual(nothing)
  expect(source.hasParts).toBe(false)
  expect(failed).toEqual([])
  expect(tools.install().status).toBe("Downloading")
})

test("closing Workbench ends the download with nothing left, and nothing begins after that", async () => {
  const tools = await open()
  tools.install()
  await tools.dispose()
  expect(source.hasParts).toBe(false)
  expect(tools.install()).toEqual(nothing)
})

test("a start removes what a crash left in the middle of a download", async () => {
  source.hasParts = true
  expect((await open()).state).toEqual(nothing)
  expect(source.hasParts).toBe(false)
})

test("a folder that can't be read or cleaned doesn't keep Workbench from starting", async () => {
  source.installed = () => Promise.reject(new Error("denied"))
  source.tidy = () => Promise.reject(new Error("denied"))
  expect((await open()).state).toEqual(nothing)
  expect(failed).toEqual(["read", "tidy"])
})

test.each([
  ["too little room", new UpdateFailure("space", "full", { missingBytes: 120 }), { status: "NoRoom", missingBytes: 120 }],
  ["room that is there again by now", new UpdateFailure("space", "full", { missingBytes: -5 }), { status: "Failed" }],
  ["a broken connection", new UpdateFailure("interrupted", "gone"), { status: "Failed" }],
] as const)("%s is told, and the next try begins from the start", async (_name, error, told) => {
  const tools = await open()
  tools.install()
  source.fail(error)
  await vi.waitFor(() => expect(tools.isDownloading).toBe(false))
  expect(tools.state).toEqual({ ...nothing, ...told })
  expect(failed).toEqual(["download"])
  expect(tools.install()).toEqual({ ...nothing, status: "Downloading" })
})

test("an older version stays until the newer one is whole, also when the update fails", async () => {
  source.whole = { version: "1.0.0", bytes: 800 }
  const older = { ...nothing, installed: "1.0.0", installedBytes: 800 }
  const tools = await open()
  expect(tools.state).toEqual({ ...older, status: "Installed" })
  expect(tools.install()).toEqual({ ...older, status: "Downloading" })
  source.fail(new UpdateFailure("unverified", "changed"))
  await vi.waitFor(() => expect(tools.isDownloading).toBe(false))
  expect(tools.state).toEqual({ ...older, status: "Failed" })
  tools.install()
  source.finish()
  await vi.waitFor(() => expect(tools.state).toEqual({ ...nothing, status: "Installed", installed: "1.1.0", installedBytes: UNPACKED }))
})

test("removed tools can be installed again, and tools in use stay whole", async () => {
  source.whole = { version: "1.1.0", bytes: UNPACKED }
  const tools = await open()
  source.isInUse = true
  expect(await tools.remove()).toMatchObject({ ok: false, error: { reason: expect.stringContaining("in use") as unknown } })
  expect(tools.state.status).toBe("Installed")
  source.isInUse = false
  // An update that a page asks for meanwhile would lose its files to the removal.
  source.whole = { version: "1.0.0", bytes: 800 }
  const older = await open()
  source.meanwhile = () => void older.install()
  expect(await older.remove()).toEqual({ ok: true, value: nothing })
  expect(source.downloads).toBe(0)
  expect(older.install().status).toBe("Downloading")
})

test("tools that an export needs are neither removed nor tidied until it ended", async () => {
  source.whole = { version: "1.0.0", bytes: 800 }
  const tools = await open()
  isNeeded = true
  expect(await tools.remove()).toEqual({ ok: false, error: { code: "denied", reason: "A video is being made. Wait until it is ready, or cancel it in Benevox.", recovery: "retry" } })
  expect(source.whole).toBeDefined()
  source.tidy = () => Promise.reject(new Error("The older version runs"))
  tools.install()
  source.finish()
  await vi.waitFor(() => expect(tools.state).toMatchObject({ status: "Installed", installed: "1.1.0" }))
  expect(failed).toEqual([])
})

test("tools of which only a file is left count as removed", async () => {
  source.whole = { version: "1.1.0", bytes: UNPACKED }
  source.isLeftBehind = true
  const tools = await open()
  expect(await tools.remove()).toEqual({ ok: true, value: nothing })
  expect(failed).toEqual(["remove"])
})
