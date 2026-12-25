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
