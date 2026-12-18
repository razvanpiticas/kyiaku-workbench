import { execFile } from "node:child_process"
import { createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate, type KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import type { Channel } from "./channel.ts"

const run = promisify(execFile)

export interface Signing {
  /** Signs release manifests. Its public half is the channel's trust root. */
  readonly releaseKey: KeyObject
  readonly windowsCertificate?: { readonly file: string, readonly password: string }
}

/** Production keys come from the release environment only. The test channel makes its own throwaway pair. */
export async function loadSigning({ name }: Channel, folder: string): Promise<Signing> {
  return name === "production" ? productionSigning() : testSigning(folder)
}

async function productionSigning(): Promise<Signing> {
  const releaseKey = createPrivateKey(await readFile(required("WORKBENCH_RELEASE_KEY_FILE")))
  if (process.platform !== "win32") return { releaseKey }
  return { releaseKey, windowsCertificate: { file: required("CSC_LINK"), password: required("CSC_KEY_PASSWORD") } }
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`A production package needs ${name}`)
  return value
}

/** Kept between builds so one test build can follow another. Nothing is added to a certificate store. */
async function testSigning(folder: string): Promise<Signing> {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const releaseKeyFile = join(folder, "test-release-key.pem")
  if (!existsSync(releaseKeyFile)) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    await writeFile(releaseKeyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 })
    await writeFile(join(folder, "test-release-key.pub.pem"), publicKey.export({ type: "spki", format: "pem" }))
  }
  const releaseKey = createPrivateKey(await readFile(releaseKeyFile))
  if (process.platform !== "win32") return { releaseKey }

  const file = join(folder, "test-code-signing.pfx")
  const passwordFile = join(folder, "test-code-signing.password")
  if (!existsSync(file)) await createTestCertificate(folder, file, passwordFile)
  return { releaseKey, windowsCertificate: { file, password: await readFile(passwordFile, "utf8") } }
}

async function createTestCertificate(folder: string, file: string, passwordFile: string): Promise<void> {
  const openssl = findOpenssl()
  const [key, certificate] = [join(folder, "test-code-signing.key"), join(folder, "test-code-signing.crt")]
  await writeFile(passwordFile, randomBytes(24).toString("hex"), { mode: 0o600 })
  // Git's shell rewrites arguments that start with a slash, and this call must not depend on it.
  const options = { env: { ...process.env, MSYS_NO_PATHCONV: "1" } }
  await run(openssl, [
    "req", "-x509", "-newkey", "rsa:3072", "-nodes", "-sha256", "-days", "365", "-subj", "/CN=Workbench Test Signing",
    "-addext", "keyUsage=critical,digitalSignature", "-addext", "extendedKeyUsage=codeSigning", "-keyout", key, "-out", certificate,
  ], options)
  await run(openssl, ["pkcs12", "-export", "-inkey", key, "-in", certificate, "-out", file, "-passout", `file:${passwordFile}`], options)
  const { fingerprint } = new X509Certificate(await readFile(certificate))
  await writeFile(join(folder, "test-code-signing.thumbprint"), fingerprint.replaceAll(":", ""))
}

function findOpenssl(): string {
  const bundled = join(process.env["ProgramFiles"] ?? "", "Git", "usr", "bin", "openssl.exe")
  return existsSync(bundled) ? bundled : "openssl"
}
