import { createHash, sign, verify, type KeyObject } from "node:crypto"
import { createReadStream } from "node:fs"

import { HELPER_PROTOCOL, releaseSchema, type Release } from "@workbench/contracts"

interface ReleaseArtifact {
  readonly file: string
  readonly version: string
  readonly os: Release["os"]
  readonly arch: Release["arch"]
  readonly url: string
}

/** Binds one installer's bytes to its version, system and helper protocol. */
export async function signRelease(artifact: ReleaseArtifact, privateKey: KeyObject): Promise<Release> {
  const { file, version, os, arch, url } = artifact
  const unsigned = { version, os, arch, url, digest: await digestOf(file), protocol: HELPER_PROTOCOL } as const
  return releaseSchema.parse({ ...unsigned, signature: sign(null, statement(unsigned), privateKey).toString("base64") })
}

/** Throws unless the trust root signed this manifest and the file still has the signed bytes. */
export async function verifyRelease(manifest: unknown, file: string, trustRoot: KeyObject): Promise<Release> {
  const release = releaseSchema.parse(manifest)
  if (!verify(null, statement(release), trustRoot, Buffer.from(release.signature, "base64"))) {
    throw new Error("The release isn't signed by this channel")
  }
  if (await digestOf(file) !== release.digest) throw new Error("The installer doesn't match its release")
  return release
}

function statement({ version, os, arch, url, digest, protocol }: Omit<Release, "signature">): Buffer {
  return Buffer.from(JSON.stringify([version, os, arch, url, digest, protocol]))
}

async function digestOf(file: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}
