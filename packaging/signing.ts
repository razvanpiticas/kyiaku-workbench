import { execFile } from "node:child_process"
import { createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate, type KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import type { ReleaseTrust } from "@workbench/contracts"

import type { Channel } from "./channel.ts"

const run = promisify(execFile)
const THUMBPRINT_FILE = "test-code-signing.thumbprint"

export interface Signing {
  /** Signs release manifests. Its public half is the channel's trust root. */
  readonly releaseKey: KeyObject
  readonly windowsCertificate?: { readonly file: string, readonly password: string }
  /** Whom an update's program must be signed by. Linux programs, and Windows programs without a certificate, carry no signature of their own. */
  readonly signer?: NonNullable<ReleaseTrust["signer"]>
  /** Released Linux builds only: the GPG key that signs each rpm and every Linux file's detached .asc, and its passphrase's file. */
  readonly gpg?: { readonly key: string, readonly passphraseFile: string }
}

/** A released channel's keys come from the release environment only. The test channel makes its own throwaway pair. */
export async function loadSigning({ released }: Channel, folder: string): Promise<Signing> {
  return released ? releasedSigning() : testSigning(folder)
}

/** A released Linux build always signs with GPG. A released Windows build is signed only when the release environment holds a certificate in CSC_LINK. */
async function releasedSigning(): Promise<Signing> {
  const releaseKey = createPrivateKey(await readFile(required("WORKBENCH_RELEASE_KEY_FILE")))
  if (process.platform === "darwin") return { releaseKey, signer: appleTeam() }
  if (process.platform === "linux") {
    return { releaseKey, gpg: { key: required("WORKBENCH_GPG_KEY"), passphraseFile: required("WORKBENCH_GPG_PASSPHRASE_FILE") } }
  }
  if (!process.env["CSC_LINK"]) return { releaseKey }
  return {
    releaseKey,
    windowsCertificate: { file: required("CSC_LINK"), password: required("CSC_KEY_PASSWORD") },
    signer: { kind: "organization", name: required("WORKBENCH_PUBLISHER") },
  }
}

/** Apple signs for a team, in test builds too. */
function appleTeam(): NonNullable<Signing["signer"]> {
  return { kind: "appleTeam", name: required("WORKBENCH_APPLE_TEAM") }
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`A released package needs ${name}`)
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
  if (process.platform === "darwin") return { releaseKey, signer: appleTeam() }
  if (process.platform !== "win32") return { releaseKey }

  const file = join(folder, "test-code-signing.pfx")
  const passwordFile = join(folder, "test-code-signing.password")
  if (!existsSync(file)) await createTestCertificate(folder, file, passwordFile)
  return {
    releaseKey,
    windowsCertificate: { file, password: await readFile(passwordFile, "utf8") },
    signer: { kind: "thumbprint", name: await readFile(join(folder, THUMBPRINT_FILE), "utf8") },
  }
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
  await writeFile(join(folder, THUMBPRINT_FILE), fingerprint.replaceAll(":", ""))
}

export function findOpenssl(): string {
  const bundled = join(process.env["ProgramFiles"] ?? "", "Git", "usr", "bin", "openssl.exe")
  return existsSync(bundled) ? bundled : "openssl"
}
