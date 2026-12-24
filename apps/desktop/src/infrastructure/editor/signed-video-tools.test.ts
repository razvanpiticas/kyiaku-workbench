import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { SignedVideoTools } from "@workbench/contracts"
import { expect, test } from "vitest"

import { SignedVideoToolsFolder } from "./signed-video-tools.ts"

const offered: SignedVideoTools = {
  kind: "video-tools", version: "1.10.0", os: "win32", arch: "x64", url: "https://release.test/video-tools.zip",
  digest: "0".repeat(64), size: 10, unpacked: 7, signature: "",
}

test("a version gets its name once it is whole, takes the place of the older one, and goes without a rest", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-tools-"))
  try {
    const tools = new SignedVideoToolsFolder({ offered, folder, release: () => Promise.resolve(), download: { fetch: async (_file, part) => {
      expect(await readdir(part)).toEqual([])
      await writeFile(join(part, "program"), "program")
    } } })
    for (const left of ["1.9.0", "1.10.0.part"]) {
      await mkdir(join(folder, left))
      await writeFile(join(folder, left, "left"), "old")
    }
    expect(await tools.installed()).toEqual({ version: "1.9.0", bytes: 3 })
    await tools.fetch(() => undefined, new AbortController().signal)
    expect(await tools.installed()).toEqual({ version: "1.10.0", bytes: 7 })
    await mkdir(join(folder, "1.11.0.part"))
    await tools.tidy()
    expect(await readdir(folder)).toEqual(["1.10.0"])
    await tools.remove()
    expect(await readdir(folder)).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
