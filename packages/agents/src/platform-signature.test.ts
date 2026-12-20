import { copyFile, mkdtemp, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "vitest"

import { verifyAuthenticode } from "./platform-signature.ts"

const signal = new AbortController().signal
const check = (file: string, signer: string | { thumbprint: string }) =>
  verifyAuthenticode({ file, env: process.env, cwd: tmpdir() }, signer, signal)

test.runIf(process.platform === "win32")("accepts only an intact file signed by the named organization", async () => {
  // node.exe carries its own signature, so a copy can be checked and changed.
  await expect(check(process.execPath, "OpenJS Foundation")).resolves.toBeUndefined()
  await expect(check(process.execPath, "OpenJS")).rejects.toThrow("isn't signed by OpenJS")

  const folder = await mkdtemp(join(tmpdir(), "workbench-signature-"))
  const changed = join(folder, "node.exe")
  await copyFile(process.execPath, changed)
  const file = await open(changed, "r+")
  await file.write(Buffer.from([0xff, 0xfe]), 0, 2, 1_000_000)
  await file.close()
  await expect(check(changed, "OpenJS Foundation")).rejects.toThrow("isn't signed by OpenJS Foundation")
  await expect(check(process.execPath, { thumbprint: "0".repeat(40) })).rejects.toThrow("expected certificate")
  await rm(folder, { recursive: true, force: true })
}, 30_000)
