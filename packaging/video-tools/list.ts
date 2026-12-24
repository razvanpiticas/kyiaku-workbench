import { sign, verify, type KeyObject } from "node:crypto"

import { videoToolsSchema, type BuiltVideoTools, type SignedVideoTools } from "@workbench/contracts"

/** Makes the list that a package of Workbench holds. */
export function signVideoTools(built: BuiltVideoTools, privateKey: KeyObject): SignedVideoTools {
  return videoToolsSchema.parse({ ...built, signature: sign(null, statement(built), privateKey).toString("base64") })
}

/** Throws unless the trust root signed this list. */
export function readVideoTools(list: unknown, trustRoot: KeyObject): SignedVideoTools {
  const tools = videoToolsSchema.parse(list)
  if (!verify(null, statement(tools), trustRoot, Buffer.from(tools.signature, "base64"))) {
    throw new Error("The video tools aren't signed by this channel")
  }
  return tools
}

/** It starts with its kind. A release's statement starts with a version, so neither ever counts as the other. */
function statement({ kind, version, os, arch, url, digest, size, unpacked }: BuiltVideoTools): Buffer {
  return Buffer.from(JSON.stringify([kind, version, os, arch, url, digest, size, unpacked]))
}
