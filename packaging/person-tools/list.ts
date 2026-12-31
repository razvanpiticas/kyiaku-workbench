import { sign, verify, type KeyObject } from "node:crypto"

import { personDownloadSchema, type BuiltPersonDownload, type PersonDownload } from "@workbench/contracts"

/** A channel signs each download with its role. A signed list for one platform is never offered to another. */
function statement({ kind, version, os, arch, url, digest, size, unpacked }: BuiltPersonDownload[keyof BuiltPersonDownload]): Buffer {
  return Buffer.from(JSON.stringify([kind, version, os, arch, url, digest, size, unpacked]))
}

export function signPersonTools({ clips, photographs }: BuiltPersonDownload, key: KeyObject): PersonDownload {
  return personDownloadSchema.parse({
    clips: { ...clips, signature: sign(null, statement(clips), key).toString("base64") },
    photographs: { ...photographs, signature: sign(null, statement(photographs), key).toString("base64") },
  })
}

export function readPersonTools(list: unknown, key: KeyObject): PersonDownload {
  const result = personDownloadSchema.parse(list)
  for (const file of Object.values(result)) {
    if (!verify(null, statement(file), key, Buffer.from(file.signature, "base64"))) throw new Error("The person tools aren't signed by this channel")
    if (file.os !== process.platform || file.arch !== process.arch) throw new Error("The person tools are for another kind of computer")
    if (file.version !== result.clips.version) throw new Error("These person tools don't go together")
  }
  return result
}
