import { mkdtemp, open, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { writeWhole } from "./whole-file.ts"

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "whole-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

test("a file that another program reads at that moment is still replaced", async () => {
  const file = join(folder, "settings.json")
  await writeWhole(file, "old")
  const reader = await open(file)
  setTimeout(() => void reader.close(), 150)
  await writeWhole(file, "new")
  expect(await readFile(file, "utf8")).toBe("new")
  expect(await readdir(folder)).toEqual(["settings.json"])
})
