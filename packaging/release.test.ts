import { generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { signRelease, verifyRelease } from "./release.ts"

const test1 = generateKeyPairSync("ed25519")
const production = generateKeyPairSync("ed25519")
let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-release-"))
  file = join(folder, "installer.exe")
  await writeFile(file, "installer bytes")
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const sign = () => signRelease({ file, version: "0.1.0", os: "win32", arch: "x64", url: "https://release.test/installer.exe", unpacked: 4096 }, test1.privateKey)

test("accepts the signed installer", async () => {
  const release = await sign()
  expect(release).toMatchObject({ size: "installer bytes".length, unpacked: 4096 })
  await expect(verifyRelease(JSON.parse(JSON.stringify(release)), file, test1.publicKey)).resolves.toEqual(release)
})

test("refuses changed bytes, changed fields and the other channel's key", async () => {
  const release = await sign()
  for (const change of [{ version: "9.0.0" }, { size: 1 }, { unpacked: 1 }]) {
    await expect(verifyRelease({ ...release, ...change }, file, test1.publicKey)).rejects.toThrow("isn't signed")
  }
  await expect(verifyRelease(release, file, production.publicKey)).rejects.toThrow("isn't signed")
  await writeFile(file, "installer byte5")
  await expect(verifyRelease(release, file, test1.publicKey)).rejects.toThrow("doesn't match")
})
