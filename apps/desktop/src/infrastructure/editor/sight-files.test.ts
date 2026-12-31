import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { expect, test } from "vitest"

import { LocalSightFiles } from "./sight-files.ts"

test("a failed comparison removes its own inputs and leaves the caller's pictures and another request in place", async () => {
  const root = await mkdtemp(join(tmpdir(), "workbench-sight-"))
  try {
    const disk = new LocalSightFiles(root)
    const result = await disk.destination(undefined, "answer", 0)
    await writeFile(result, "output")
    await disk.temporary(async other => {
      const first = await disk.destination(other, "one", 0)
      await writeFile(first, "one")
      const problem = new Error("Missing file")
      await expect(disk.temporary(async current => {
        await writeFile(await disk.destination(current, "two", 0), "two")
        throw problem
      })).rejects.toBe(problem)
      expect(await readdir(other)).toEqual([basename(first)])
      expect((await readdir(join(root, "sight"))).sort()).toEqual([basename(result), basename(other)].sort())
    })
    expect(await readdir(join(root, "sight"))).toEqual([basename(result)])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
