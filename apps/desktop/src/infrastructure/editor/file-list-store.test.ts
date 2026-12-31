import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import type { LocalFile } from "../../application/editor/file-kinds.ts"
import { FileListStore } from "./file-list-store.ts"

const RECORDING = {
  id: "0199f0d0-0000-7000-8000-000000000001", kind: "Recording", name: "week.mkv", path: "/videos/week.mkv", changedAtMs: 1,
  facts: { fingerprint: "a".repeat(64), sizeBytes: 214_000_000, lengthMs: 94_000, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: [] },
} as const satisfies LocalFile
const PICTURE = { id: "0199f0d0-0000-7000-8000-000000000004", kind: "Picture", name: "logo.png", path: "/art/logo.png", changedAtMs: 2, facts: { fingerprint: "b".repeat(64), sizeBytes: 48_213 } } as const satisfies LocalFile

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "workbench-files-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

test("the list of an older Workbench is read, and stays one that it can read", async () => {
  const before = `${JSON.stringify([RECORDING], undefined, 2)}\n`
  await writeFile(join(folder, "files.json"), before)
  const store = new FileListStore(folder)
  expect(await store.read()).toEqual([RECORDING])

  const now: readonly LocalFile[] = [{ ...RECORDING, usedAtMs: { PictureOrClip: 5 } }, { ...PICTURE, usedAtMs: { PictureOrClip: 7 } }]
  await store.write(now)
  expect(await readFile(join(folder, "files.json"), "utf8")).toBe(before)
  expect(await new FileListStore(folder).read()).toEqual(now)
})

test("a private clip, a font and a voice use leave both lists of the released Workbench readable", async () => {
  const projectId = "0199f0d0-0000-7000-8000-000000000022"
  const font = { ...PICTURE, kind: "Font", id: "0199f0d0-0000-7000-8000-000000000005", usedAtMs: { SceneFile: 7 }, name: "letters.woff2" } as const
  const copy = { ...RECORDING, id: "0199f0d0-0000-7000-8000-000000000006", madeFor: [projectId], usedAtMs: { PictureOrClip: 8 } } as const
  const voice = { ...PICTURE, kind: "Sound", name: "talk.wav", facts: { ...PICTURE.facts, lengthMs: 1800, soundTracks: [] } } satisfies LocalFile
  const added = join(folder, "added-files.json")
  const store = new FileListStore(folder)
  await store.write([RECORDING, { ...voice, usedAtMs: { Music: 1 } }])
  const old = await readFile(added, "utf8")
  const current = [RECORDING, { ...voice, usedAtMs: { Music: 1, Voice: 2 } }, font, copy]
  await store.write(current)
  expect(await readFile(added, "utf8")).toEqual(old)
  expect(JSON.parse(await readFile(join(folder, "files.json"), "utf8"))).toEqual([RECORDING])
  expect(await new FileListStore(folder).read()).toEqual(current)
})

test("a later kind of file and a later use survive a change made here", async () => {
  const list = join(folder, "scene-files.json")
  const later = { files: [{ kind: "Another", note: "keep me" }], used: [{ for: "SomeOtherUse", id: RECORDING.id, atMs: 42 }] }
  await writeFile(list, JSON.stringify(later))
  const store = new FileListStore(folder)
  expect(await store.read()).toEqual([])
  await store.write([RECORDING])
  expect(JSON.parse(await readFile(list, "utf8"))).toEqual(later)
})
