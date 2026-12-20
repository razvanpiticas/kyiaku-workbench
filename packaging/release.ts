import { createHash, sign, verify, type KeyObject } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"

import { HELPER_PROTOCOL, releaseSchema, type Release } from "@workbench/contracts"

import type { Channel } from "./channel.ts"

interface ReleaseArtifact {
  readonly file: string
  readonly version: string
  readonly os: Release["os"]
  readonly arch: Release["arch"]
  readonly url: string
  /** Bytes of the program inside. */
  readonly unpacked: number
}

/** Binds one installer's bytes to its version, system, helper protocol and the space it needs. */
export async function signRelease(artifact: ReleaseArtifact, privateKey: KeyObject): Promise<Release> {
  const { file, version, os, arch, url, unpacked } = artifact
  const unsigned = { version, os, arch, url, digest: await digestOf(file), size: (await stat(file)).size, unpacked, protocol: HELPER_PROTOCOL } as const
  return releaseSchema.parse({ ...unsigned, signature: sign(null, statement(unsigned), privateKey).toString("base64") })
}

/** Throws unless the trust root signed this manifest. */
export function readRelease(manifest: unknown, trustRoot: KeyObject): Release {
  const release = releaseSchema.parse(manifest)
  if (!verify(null, statement(release), trustRoot, Buffer.from(release.signature, "base64"))) {
    throw new Error("The release isn't signed by this channel")
  }
  return release
}

/** Throws unless the trust root signed this manifest and the file still has the signed bytes. */
export async function verifyRelease(manifest: unknown, file: string, trustRoot: KeyObject): Promise<Release> {
  const release = readRelease(manifest, trustRoot)
  if (await digestOf(file) !== release.digest) throw new Error("The installer doesn't match its release")
  return release
}

/** The manifest that always names a channel's newest release for one kind of computer. */
export function latestManifest({ executable }: Channel, os: Release["os"], arch: Release["arch"]): string {
  return `${executable}-${os}-${arch}.json`
}

function statement({ version, os, arch, url, digest, size, unpacked, protocol }: Omit<Release, "signature">): Buffer {
  return Buffer.from(JSON.stringify([version, os, arch, url, digest, size, unpacked, protocol]))
}

async function digestOf(file: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}
