import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { MOST_CODE_BYTES, type PutSceneFilesInput } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { LocalFiles } from "../../application/editor/local-files.ts"
import { SceneFolder } from "../../application/editor/scene-folder.ts"
import { FileListStore } from "./file-list-store.ts"
import { localDisk } from "./local-disk.ts"
import { MadeFiles } from "./made-files.ts"

const PROJECT = "0199f0d0-0000-7000-8000-000000000022"
const COPY = "0199f0d0-0000-7000-8000-000000000023"
const RUN = "0199f0d0-0000-7000-8000-000000000033"
const signal = new AbortController().signal
let root: string
let ours: string
let store: string
let disk: MadeFiles
let input: PutSceneFilesInput

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workbench-scenes-"))
  ours = join(root, "agent")
  store = join(root, "video")
  await mkdir(join(ours, "lib", "more"), { recursive: true })
  disk = new MadeFiles(store)
  input = { projectId: PROJECT, runId: RUN, from: ours }
})

afterEach(() => rm(root, { recursive: true, force: true }))

test("a folder keeps names, nested patterns and the precise bytes of code, including its UTF-8 mark", async () => {
  const script = "\ufeff// Început\n"
  const local = join(ours, "lib", "more", "map.js")
  await writeFile(local, "private")
  await writeFile(join(ours, "lib", "index.js"), "private")
  await writeFile(join(ours, "words.json"), "not sent")
  await writeFile(join(ours, "start.js"), script)
  await writeFile(join(ours, "voice.wav"), "sound")
  const sources = await disk.sources({ ...input, to: "intro", keepHere: ["lib/**/*.js", "words.json"], asVoice: ["voice.wav"] }, signal)
  expect(sources.get("intro/lib/more/map.js")).toEqual({ local, asVoice: false })
  expect(sources.get("intro/lib/index.js")).toHaveProperty("local")
  expect(sources.get("intro/words.json")).toHaveProperty("local")
  expect(sources.get("intro/voice.wav")).toHaveProperty("asVoice", true)
  expect(sources.get("intro/start.js")).toEqual({ bytes: Buffer.byteLength(script), text: script, sha256: createHash("sha256").update(script).digest("hex") })
})

test("a large text stays here only when named in keepHere, and invalid UTF-8 is never silently replaced", async () => {
  const path = join(ours, "lots.json")
  await writeFile(path, new Uint8Array(MOST_CODE_BYTES + 1))
  await expect(disk.sources(input, signal)).rejects.toThrow(/lots.json.*16 MB.*keepHere/)
  expect((await disk.sources({ ...input, keepHere: ["lots.json"] }, signal)).get("lots.json")).toEqual({ local: path, asVoice: false })
  await writeFile(path, Uint8Array.of(0xff))
  await expect(disk.sources(input, signal)).rejects.toThrow(/UTF-8/)
})

test("a folder can't reach through a link, take two files for one path or delete the original", async () => {
  const file = join(ours, "ours.svg")
  await writeFile(file, "<svg/>")
  await expect(disk.sources({ ...input, from: [file, file] }, signal)).rejects.toThrow(/Two files/)
  await expect(disk.sources({ ...input, from: "there" }, signal)).rejects.toThrow(/full path/)
  await expect(disk.remove(file)).rejects.toThrow()
  await mkdir(store)
  await symlink(store, join(ours, "elsewhere"), "junction")
  await expect(disk.sources(input, signal)).rejects.toThrow(/linking/)
  expect(await readFile(file, "utf8")).toEqual("<svg/>")
})

test("each file is kept once even after a rename, another project's copy and Undo, then goes only with the last project", async () => {
  const { files, folder } = setup()
  const file = join(ours, "mine.special")
  await writeFile(file, "first")
  const result = await folder.put(input, signal)
  const report = result.files[0]
  if (!report || report.kind !== "File") throw new Error("Missing file")
  const path = join(store, "made", report.file.slice(0, 16), report.file)
  await writeFile(file, "second")
  expect(await readFile(path, "utf8")).toBe("first")
  await folder.put(input, signal)
  await writeFile(join(ours, "another.special"), "first")
  await folder.put(input, signal)
  await folder.put({ projectId: PROJECT, runId: RUN, gone: ["mine.special"] }, signal)
  const paths = await readdir(join(store, "made"))
  expect(paths).toHaveLength(2)
  await folder.copied(PROJECT, COPY)
  await folder.deleted(PROJECT)
  const here = await files.here([report.file])
  const opened = await files.open(here[report.file]?.id ?? "")
  expect(opened).toMatchObject({ kind: "Data", path, madeFor: [COPY] })
  expect(await new FileListStore(store).read()).toHaveLength(2)
  await folder.deleted(COPY)
  expect(await readdir(join(store, "made"))).toEqual([])
  expect(await new FileListStore(store).read()).toEqual([])
  expect(await readFile(file, "utf8")).toBe("second")
})

test("fonts, models, libraries and data go to the server only by name, size and fingerprint", async () => {
  const { folder, put } = setup()
  for (const name of ["face.woff2", "pocket.glb", "draw.js", "numbers.json"]) await writeFile(join(ours, name), "private bytes of " + name)
  await folder.put({ ...input, keepHere: ["*.js", "*.json"] }, signal)
  const body = JSON.stringify(put.mock.calls[0]?.[1])
  for (const kind of ["Font", "Model", "Library", "Data"]) expect(body).toContain(kind)
  expect(body).not.toContain("private bytes")
  expect(body).not.toContain("agent")
  expect(body).toContain('"width":null')
  expect(body).toContain('"hasSound":false')
})

function setup() {
  const files = new LocalFiles({
    list: new FileListStore(store), disk: localDisk, engine: { read: vi.fn(), readPicture: vi.fn(), readSound: vi.fn() },
    pasted: { keep: vi.fn() }, looks: { keep: vi.fn(), holds: vi.fn(), missingFor: vi.fn(), used: vi.fn(), trim: vi.fn() },
    newId: randomUUID, now: Date.now, changed: vi.fn(), untrimmed: vi.fn(),
  })
  const put = vi.fn((_run: object, items: readonly { readonly path: string }[]) => Promise.resolve(items.map(({ path }) => ({ path, fileId: randomUUID() }))))
  const folder = new SceneFolder({ disk, files, studio: { put, voices: vi.fn(), missing: () => Promise.resolve([]), send: vi.fn() }, isOpen: () => false, failed: vi.fn() })
  return { files, put, folder }
}
