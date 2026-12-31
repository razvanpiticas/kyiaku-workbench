import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FILE_ENCODINGS, fitsFormat, namesAFile, VIDEO_ACTION, videoInputSchema } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { exportEvent } from "../../apps/desktop/src/application/editor/agent-exports.ts"
import { FileInUse } from "../../apps/desktop/src/application/editor/export-ports.ts"
import { FoundersFolders } from "../../apps/desktop/src/infrastructure/editor/computer-folders.ts"
import { ExportRows } from "../../apps/desktop/src/infrastructure/editor/export-rows.ts"
import { SavedPictures } from "../../apps/desktop/src/infrastructure/editor/saved-pictures.ts"
import { LocalSightFiles } from "../../apps/desktop/src/infrastructure/editor/sight-files.ts"

vi.mock("electron", () => ({ nativeImage: {} }))

const projectId = "0199f0d0-0000-7000-8000-000000000022"
const request = "0199f0d0-0000-7000-8000-000000000033"
const signal = new AbortController().signal
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAA//8BAJYSBFAAAAAASUVORK5CYII=", "base64")
let root: string
let computer: FoundersFolders

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workbench-export-files-"))
  computer = new FoundersFolders({ videos: root, choose: () => Promise.resolve(undefined), open: () => Promise.resolve(""), reveal: () => undefined })
})
afterEach(async () => rm(root, { recursive: true, force: true }))

test("one picture is a PNG uploaded by this view and a new file under the chosen folder", async () => {
  const saved = new SavedPictures(new LocalSightFiles(root), { at: id => id === "first" ? computer.first : undefined }, computer)
  const view = {}
  const body = (bytes = png) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
  expect(await saved.take(view, request, body(png.subarray(0, -1)))).toBe(false)
  expect(await saved.take(view, request, body())).toBe(true)
  const wanted = { request, projectId, fileName: "Card", folder: "first" }
  expect(await saved.save({}, wanted)).toMatchObject({ ok: false })
  expect(await saved.save(view, { ...wanted, folder: ".." })).toMatchObject({ ok: false })
  await mkdir(computer.first)
  await writeFile(join(computer.first, "Card.png"), "original")
  expect(await saved.save(view, wanted)).toMatchObject({ ok: true, value: { fileName: "Card 2.png", sizeBytes: png.length } })
  expect(await readFile(join(computer.first, "Card 2.png"))).toEqual(png)
  expect(await readFile(join(computer.first, "Card.png"), "utf8")).toBe("original")
  expect(await saved.save(view, wanted)).toMatchObject({ ok: false })
  expect(await readdir(join(root, "sight"))).toEqual([])
})

test("a sequence never replaces or removes an existing folder", async () => {
  const { video } = computer.parts(root, request, "Pictures")
  await mkdir(video)
  await writeFile(join(video, "000001.png"), png)
  await mkdir(join(root, "Cards"))
  await writeFile(join(root, "Cards", "keep.txt"), "keep")
  await expect(computer.keep(root, request, "Cards", "Pictures")).rejects.toBeInstanceOf(FileInUse)
  expect(await computer.keep(root, request, "Cards 2", "Pictures")).toBe(png.length)
  expect(await readdir(join(root, "Cards 2"))).toEqual(["000001.png"])
  expect(await readdir(join(root, "Cards"))).toEqual(["keep.txt"])
  expect((await computer.takenNames(root)).toSorted()).toEqual(["Cards", "Cards 2"])
})

test("CSV and JSON become rows with local pictures and no disk locations", async () => {
  const picture = { id: request, fileName: "Card.png", fingerprint: "a".repeat(64), sizeBytes: png.length, kind: "Picture" as const }
  const add = vi.fn().mockResolvedValue({ ok: true, value: picture })
  const rows = new ExportRows({ add })
  const sheet = join(root, "list.csv")
  const local = join(root, "Card.png")
  await writeFile(local, png)
  await writeFile(sheet, '\ufeffname,title,logo\r\nInk,"Blue, ""green""\r\nand red",' + local + "\r\nOil,Today," + local + "\r\n")
  const parsed = videoInputSchema[VIDEO_ACTION.export].parse({ projectId, kind: "Mov", rows: sheet, nameBy: "name", values: { Logo: "logo" }, picturesASecond: 50 })
  expect(namesAFile(VIDEO_ACTION.export, parsed)).toBe(false)
  const asked = await exportEvent(parsed, request, rows, signal)
  expect(asked).toMatchObject({
    kind: "agentExport", fileKind: "Mov", request, projectId, nameBy: "name", values: { Logo: "logo" }, frameRate: 50,
    rows: [{ name: "Ink", title: 'Blue, "green"\r\nand red', logo: picture }, { name: "Oil", title: "Today", logo: picture }],
  })
  expect(add).toHaveBeenCalledOnce()
  expect(JSON.stringify(asked)).not.toContain(root)
  const json = join(root, "list.json")
  await writeFile(json, JSON.stringify([{ name: "Another", logo: join(root, "gone.png") }]))
  expect(await rows.read(json, signal)).toEqual([{ name: "Another", logo: { $missingPicture: "gone.png" } }])
  await writeFile(sheet, "name,name\na,b")
  await expect(rows.read(sheet, signal)).rejects.toThrow("column")
  await writeFile(sheet, 'name,title\na,"open')
  await expect(rows.read(sheet, signal)).rejects.toThrow("quote")
  expect(videoInputSchema.follow_export.safeParse({ exportId: request, stop: true, goOn: true }).success).toBe(false)
})

test("file limits apply before the large-picture trial", () => {
  const base = { width: 8192, height: 4320, frameRate: 120, isFullColour: false, isHdr: false, kind: "Mp4" as const }
  expect(fitsFormat(base)).toBe(true)
  expect(fitsFormat({ ...base, frameRate: 121 })).toBe(false)
  expect(fitsFormat({ ...base, frameRate: 240, isHdr: true })).toBe(true)
  expect(fitsFormat({ ...base, isFullColour: true, isHdr: true })).toBe(false)
  expect(fitsFormat({ ...base, kind: "Mov", height: 8193 })).toBe(false)
  expect(fitsFormat({ ...base, kind: "Gif", frameRate: 51 })).toBe(false)
  expect(fitsFormat({ ...base, kind: "Gif", frameRate: 50 })).toBe(true)
  expect(FILE_ENCODINGS.WebM.form).toBe("Bgra")
})
