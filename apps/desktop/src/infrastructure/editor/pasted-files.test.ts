import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { afterAll, beforeAll, expect, test } from "vitest"

import { PastedPictures } from "./pasted-files.ts"

let folder: string
beforeAll(async () => { folder = await mkdtemp(join(tmpdir(), "pasted-")) })
afterAll(() => rm(folder, { recursive: true }))

test("a pasted picture is kept under its name as far as a file can have it, and is taken back only when it was not there before", async () => {
  const pasted = new PastedPictures(folder)
  const names = ["image.png", `${"a".repeat(118)}.png`, `${"a".repeat(115)}\u{1F600}.webp`, "what?.jpg", ".png"]
  const kept = await Promise.all(names.map((name, place) => pasted.keep(name, Uint8Array.of(place))))
  expect(kept.map(({ path }) => basename(path))).toEqual(["image.png", `${"a".repeat(116)}.png`, `${"a".repeat(115)}.webp`, "picture.jpg", "picture.png"])

  const [first, second] = [kept[0], await pasted.keep("image.png", Uint8Array.of(0))]
  await second.takeBack()
  expect(first && [...await readFile(first.path)]).toEqual([0])
  await first?.takeBack()
  expect(await readdir(join(folder, "pasted"))).toHaveLength(names.length - 1)
})
