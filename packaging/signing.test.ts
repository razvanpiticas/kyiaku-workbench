import { generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { CHANNELS } from "./channel.ts"
import { loadSigning } from "./signing.ts"

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-signing-"))
  const keyFile = join(folder, "release.pem")
  await writeFile(keyFile, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }))
  vi.stubEnv("WORKBENCH_RELEASE_KEY_FILE", keyFile)
  vi.stubEnv("CSC_LINK", undefined)
  vi.spyOn(process, "platform", "get").mockReturnValue("win32")
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(folder, { recursive: true, force: true })
})

test.each(["dev", "production"] as const)("a released %s build for Windows is unsigned without a certificate, and its trust names no signer", async name => {
  const signing = await loadSigning(CHANNELS[name], join(folder, "unused"))
  expect(signing.releaseKey.asymmetricKeyType).toBe("ed25519")
  expect(signing).not.toHaveProperty("windowsCertificate")
  expect(signing).not.toHaveProperty("signer")
})

test("a certificate signs a released Windows build for the publisher it names, and needs both", async () => {
  vi.stubEnv("CSC_LINK", join(folder, "certificate.pfx"))
  vi.stubEnv("CSC_KEY_PASSWORD", undefined)
  await expect(loadSigning(CHANNELS.production, folder)).rejects.toThrow("A released package needs CSC_KEY_PASSWORD")
  vi.stubEnv("CSC_KEY_PASSWORD", "password")
  vi.stubEnv("WORKBENCH_PUBLISHER", "Kyiaku")
  expect(await loadSigning(CHANNELS.production, folder)).toMatchObject({
    windowsCertificate: { file: join(folder, "certificate.pfx"), password: "password" },
    signer: { kind: "organization", name: "Kyiaku" },
  })
})

test("a released build takes its release key from the environment only", async () => {
  vi.stubEnv("WORKBENCH_RELEASE_KEY_FILE", undefined)
  await expect(loadSigning(CHANNELS.dev, folder)).rejects.toThrow("A released package needs WORKBENCH_RELEASE_KEY_FILE")
})

test("a released Linux build signs with the GPG key the release environment names, and needs its passphrase file", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux")
  vi.stubEnv("WORKBENCH_GPG_KEY", "EEE6CE9DB8A6124CA5A09790B445C9F0F6AF08F0")
  vi.stubEnv("WORKBENCH_GPG_PASSPHRASE_FILE", undefined)
  await expect(loadSigning(CHANNELS.dev, folder)).rejects.toThrow("A released package needs WORKBENCH_GPG_PASSPHRASE_FILE")
  vi.stubEnv("WORKBENCH_GPG_PASSPHRASE_FILE", join(folder, "passphrase"))
  const signing = await loadSigning(CHANNELS.production, folder)
  expect(signing.gpg).toEqual({ key: "EEE6CE9DB8A6124CA5A09790B445C9F0F6AF08F0", passphraseFile: join(folder, "passphrase") })
  expect(signing).not.toHaveProperty("signer")
})
