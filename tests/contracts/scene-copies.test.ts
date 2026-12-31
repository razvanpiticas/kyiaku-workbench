import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { VIDEO_ACTION, videoInputSchema } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { ProjectAssets } from "../../apps/desktop/src/application/editor/agent-files.ts"
import type { LocalFile } from "../../apps/desktop/src/application/editor/file-kinds.ts"
import { SceneCopies } from "../../apps/desktop/src/infrastructure/editor/scene-copies.ts"

const projectId = "0199f0d0-0000-7000-8000-000000000022"
const id = "0199f0d0-0000-7000-8000-000000000033"
const fingerprint = "2".repeat(64)
const code = "f".repeat(64)
const project: ProjectAssets = {
  files: [{ id, fileName: "font.woff2", fingerprint, kind: "Font", lengthMs: null }],
  folder: { "scene/start.html": { code }, "scene/font.woff2": { fileId: id }, "missing.mkv": { fileId: "gone" } },
}
const signal = new AbortController().signal
let root: string
let into: string
let local: LocalFile
let copies: SceneCopies
const read = vi.fn(() => Promise.resolve(join(root, "text")))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workbench-scene-copies-"))
  into = join(root, "my-files")
  local = { id, kind: "Font", path: join(root, "font"), name: "font.woff2", changedAtMs: 1, facts: { fingerprint, sizeBytes: 4 } }
  await writeFile(local.path, "font")
  await writeFile(join(root, "text"), "<h1>A title</h1>")
  read.mockClear()
  copies = new SceneCopies({
    here: () => Promise.resolve({ [fingerprint]: { id, isMissing: false } }),
    open: found => Promise.resolve(found === id ? local : undefined),
  }, { read })
})
afterEach(async () => rm(root, { recursive: true, force: true }))

test("a closed project yields its own code and this computer's files in order, naming missing ones", async () => {
  const result = await copies.get({ projectId, into }, project, signal)
  expect(result).toEqual({ files: ["scene/start.html", "scene/font.woff2"], missing: ["missing.mkv"], refused: [] })
  expect(read).toHaveBeenCalledWith(projectId, code, signal)
  expect(await readFile(join(into, "scene", "start.html"), "utf8")).toBe("<h1>A title</h1>")
  expect(await readFile(join(into, "scene", "font.woff2"), "utf8")).toBe("font")
  await writeFile(join(into, "scene", "font.woff2"), "changed")
  expect(await readFile(local.path, "utf8")).toBe("font")
  const again = await copies.get({ projectId, into, paths: ["scene/font.woff2", "unknown.png"] }, project, signal)
  expect(again).toEqual({ files: [], missing: ["unknown.png"], refused: [{ path: "scene/font.woff2", why: "A file with this name is there already." }] })
  expect(await readFile(join(into, "scene", "font.woff2"), "utf8")).toBe("changed")
  expect(read).toHaveBeenCalledOnce()
})

test("neither a project name nor a directory link can write outside the named folder", async () => {
  const outside = join(root, "outside")
  await mkdir(into)
  await mkdir(outside)
  await symlink(outside, join(into, "scene"), "junction")
  const refused = await copies.get({ projectId, into, paths: ["../over.txt", "scene/start.html"] }, project, signal)
  expect(refused.refused.map(item => item.path)).toEqual(["../over.txt", "scene/start.html"])
  expect(await readdir(outside)).toEqual([])
  await expect(copies.get({ projectId, into: "relative" }, project, signal)).rejects.toThrow(/full path/)
  await expect(copies.get({ projectId, into: "//server/share" }, project, signal)).rejects.toThrow(/full path/)
})

test("the tool takes only project paths to select, and never accepts a path in place of a file id", () => {
  const get = videoInputSchema[VIDEO_ACTION.get]
  expect(get.safeParse({ projectId, into, paths: ["root/page.html"] }).success).toBe(true)
  for (const path of ["../other", "dir/ /file.html", "dir/\u00a0/file.html"]) expect(get.safeParse({ projectId, into, paths: [path] }).success).toBe(false)
  const cut = videoInputSchema[VIDEO_ACTION.person]
  for (const input of [{ file: fingerprint }, { file: id }, { path: "C:/mine/a clip.mp4", to: "intro" }]) expect(cut.safeParse({ projectId, ...input }).success).toBe(true)
  for (const input of [{}, { file: "path.mov" }, { file: fingerprint, path: "one.mov" }, { path: "one.mov", to: ".." }]) expect(cut.safeParse({ projectId, ...input }).success).toBe(false)
  const words = videoInputSchema[VIDEO_ACTION.transcribe]
  expect(words.safeParse({ projectId, file: fingerprint }).success).toBe(true)
  expect(words.safeParse({ projectId, file: id }).success).toBe(true)
  expect(words.safeParse({ projectId, file: id, recordingId: id }).success).toBe(false)
})
