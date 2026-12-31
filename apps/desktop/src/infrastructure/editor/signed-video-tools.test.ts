import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PHOTO_MODEL, type SignedVideoTools } from "@workbench/contracts"
import { expect, test } from "vitest"

import { photographDownload } from "./signed-person-tools.ts"
import { SignedVideoToolsFolder } from "./signed-video-tools.ts"

const offered: SignedVideoTools = {
  kind: "video-tools", version: "1.10.0", os: "win32", arch: "x64", url: "https://release.test/video-tools.zip",
  digest: "0".repeat(64), size: 10, unpacked: 7, signature: "",
}

test("a photograph model stays as one file and a damaged transfer keeps no partial copy", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-photo-"))
  try {
    const bytes = "model"
    const digest = createHash("sha256").update(bytes).digest("hex")
    let response = "wrong"
    const photographs = new SignedVideoToolsFolder({
      offered: { ...offered, kind: "person-photographs", digest, size: bytes.length, unpacked: bytes.length },
      folder, release: () => Promise.resolve(),
      download: photographDownload({ fetch: () => Promise.resolve(new Response(response)) }),
    })
    const signal = new AbortController().signal
    await expect(photographs.fetch(() => undefined, signal)).rejects.toMatchObject({ problem: "unverified" })
    expect(await readdir(folder)).toEqual([])
    response = bytes
    await photographs.fetch(() => undefined, signal)
    expect(await readFile(join(folder, offered.version, PHOTO_MODEL), "utf8")).toBe(bytes)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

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
