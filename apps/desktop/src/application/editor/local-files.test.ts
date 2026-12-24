import type { LocalRecording } from "@workbench/contracts"
import { beforeEach, describe, expect, test, vi } from "vitest"

import { LocalFiles, type LocalFile } from "./local-files.ts"
import { UnusableRecording, type RecordingFacts } from "./video-engine.ts"

const FINGERPRINT = "a".repeat(64)
const OTHER = "b".repeat(64)
const facts = (fingerprint = FINGERPRINT, lengthMs = 94_000): RecordingFacts => ({
  fingerprint, sizeBytes: 214_000_000, lengthMs, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: [{ index: 0, name: "Microphone" }],
})

/** The files on the computer: when each last changed, and what it holds or why it can't be used. */
let disk: Map<string, { readonly changedAtMs: number, readonly holds: RecordingFacts | "NoPicture" | "CantBeRead" }>
let kept: readonly LocalFile[]
const changed = vi.fn()

function open(): LocalFiles {
  let last = 0
  const holds = (path: string) => {
    const file = disk.get(path)
    if (!file) throw new Error(`Nothing is at ${path}`)
    return file.holds
  }
  return new LocalFiles({
    list: { read: () => Promise.resolve(kept), write: files => { kept = files; return Promise.resolve() } },
    disk: {
      nameOf: path => path.slice(path.lastIndexOf("/") + 1),
      look: path => {
        const file = disk.get(path)
        return Promise.resolve(file && { changedAtMs: file.changedAtMs, sizeBytes: typeof file.holds === "string" ? 1 : file.holds.sizeBytes })
      },
      fingerprint: path => {
        const found = holds(path)
        return Promise.resolve(typeof found === "string" ? OTHER : found.fingerprint)
      },
    },
    engine: { read: path => {
      const found = holds(path)
      return typeof found === "string" ? Promise.reject(new UnusableRecording(found)) : Promise.resolve(found)
    } },
    newId: () => `id-${++last}`,
    changed,
  })
}

beforeEach(() => {
  disk = new Map([["/videos/week.mkv", { changedAtMs: 1, holds: facts() }]])
  kept = []
  changed.mockClear()
})

describe("adding a recording", () => {
  test("answers its facts and an id, never where it is, and the same file keeps its id under another name", async () => {
    const files = open()
    const added = await files.add("/videos/week.mkv", "Recording")
    expect(added).toEqual({ ok: true, value: { id: "id-1", fileName: "week.mkv", ...facts() } satisfies LocalRecording })
    disk.set("/desktop/copy.MKV", { changedAtMs: 2, holds: facts() })
    expect(await files.add("/desktop/copy.MKV", "Recording")).toMatchObject({ value: { id: "id-1", fileName: "copy.MKV" } })
    expect(JSON.stringify([added, await files.here([FINGERPRINT])])).not.toContain("/videos")
    expect(kept).toHaveLength(1)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  test("two at once are both kept", async () => {
    disk.set("/videos/second.mp4", { changedAtMs: 1, holds: facts(OTHER) })
    const files = open()
    await Promise.all([files.add("/videos/week.mkv", "Recording"), files.add("/videos/second.mp4", "Recording")])
    expect(kept).toHaveLength(2)
  })

  test.each([
    ["notes.pdf", facts(), "NotAVideo"],
    ["week.mkv.txt", facts(), "NotAVideo"],
    ["song.mp4", "NoPicture", "NoPicture"],
    ["damaged.mp4", "CantBeRead", "CantBeRead"],
    ["gone.mp4", undefined, "CantBeRead"],
  ] as const)("%s is refused by its name, and nothing is kept", async (name, holds, code) => {
    if (holds) disk.set(`/videos/${name}`, { changedAtMs: 1, holds })
    expect(await open().add(`/videos/${name}`, "Recording")).toEqual({ ok: false, problem: { code, fileName: name } })
    expect(kept).toEqual([])
  })
})

describe("a recording that isn't where it was", () => {
  test("is missing until the same one is shown again, whatever it is called now", async () => {
    const files = open()
    await files.add("/videos/week.mkv", "Recording")
    disk = new Map([["/archive/monday.mkv", { changedAtMs: 7, holds: facts() }], ["/archive/week.mkv", { changedAtMs: 7, holds: facts(OTHER, 130_000) }]])
    expect(await files.here([FINGERPRINT, OTHER])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: true } })
    expect(await files.open("id-1")).toBeUndefined()

    // Another video under the same name isn't it.
    expect(await files.pointTo(FINGERPRINT, "/archive/week.mkv", "Recording")).toEqual({ ok: false, problem: { code: "AnotherRecording", fileName: "week.mkv", lengthMs: 130_000 } })
    expect(await files.open("id-1")).toBeUndefined()

    expect(await files.pointTo(FINGERPRINT, "/archive/monday.mkv", "Recording")).toMatchObject({ ok: true, value: { id: "id-1", fileName: "monday.mkv" } })
    expect(await files.here([FINGERPRINT])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: false } })
    expect(await files.open("id-1")).toMatchObject({ path: "/archive/monday.mkv" })
  })

  test("another file in its place counts as missing, and one that was only touched doesn't", async () => {
    const files = open()
    await files.add("/videos/week.mkv", "Recording")
    disk.set("/videos/week.mkv", { changedAtMs: 2, holds: facts() })
    expect(await files.here([FINGERPRINT])).toMatchObject({ [FINGERPRINT]: { isMissing: false } })
    expect(kept).toMatchObject([{ changedAtMs: 2 }])
    disk.set("/videos/week.mkv", { changedAtMs: 3, holds: facts(OTHER) })
    expect(await files.here([FINGERPRINT])).toMatchObject({ [FINGERPRINT]: { isMissing: true } })
  })
})
