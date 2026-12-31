import { createPublicKey } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { PERSON_TOOLS_FILE, PHOTO_MODEL, RELEASE_TRUST_FILE, releaseTrustSchema, UPDATE_PROBLEM, type PersonToolsState } from "@workbench/contracts"
import { readPersonTools } from "@workbench/packaging/person-tools"
import { downloadVerified, type Fetcher } from "@workbench/programs"

import { PersonTools } from "../../application/editor/person-tools.ts"
import { UpdateFailure } from "../../application/updates.ts"
import { expecting } from "../expected-problems.ts"
import { freeBytes } from "../folders.ts"
import type { SignedDownload } from "../signed-download.ts"
import { SignedVideoToolsFolder } from "./signed-video-tools.ts"

interface PersonToolsParts {
  readonly program: string
  readonly folder: string
  readonly download: Pick<SignedDownload, "fetch">
  readonly host: Fetcher
  readonly isNeeded: () => boolean
  readonly release: () => Promise<void>
  readonly changed: (state: PersonToolsState) => void
  readonly failed: (step: string, error: unknown) => void
}

const SPARE_BYTES = 256 * 1024 * 1024

/** The same photograph model goes to every system and needs no unpacking. The tools folder removes partial files. */
export function photographDownload(host: Fetcher): Pick<SignedDownload, "fetch"> {
  return {
    async fetch({ url, digest, size }, folder, onBytes, signal) {
      const missingBytes = size + SPARE_BYTES - await freeBytes(folder)
      if (missingBytes > 0) throw new UpdateFailure(UPDATE_PROBLEM.space, "The model doesn't fit on this disk", { missingBytes })
      const file = join(folder, PHOTO_MODEL)
      await expecting(() => downloadVerified(host, { url, digest, size, file, onProgress: share => onBytes(Math.round(share * size)) }, signal))
    },
  }
}

/** Only an offer signed by this Workbench's channel may name the runtime to load into the person process. */
export async function personTools({ program, folder, download, release, host, ...deps }: PersonToolsParts): Promise<PersonTools | undefined> {
  const list = await readFile(join(program, PERSON_TOOLS_FILE), "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  })
  if (!list) return undefined
  const trust = releaseTrustSchema.parse(JSON.parse(await readFile(join(program, RELEASE_TRUST_FILE), "utf8")))
  const offered = readPersonTools(JSON.parse(list), createPublicKey(trust.key))
  return PersonTools.open({
    ...deps,
    clips: new SignedVideoToolsFolder({ offered: offered.clips, folder: join(folder, "person", "clips"), download, release }),
    photographs: new SignedVideoToolsFolder({ offered: offered.photographs, folder: join(folder, "person", "photographs"), download: photographDownload(host), release }),
    photoFile: root => join(root, PHOTO_MODEL),
  })
}
