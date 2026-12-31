import type { KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { builtPersonDownloadSchema, PERSON_TOOLS_FILE, type BuiltPersonDownload, type SignedFile } from "@workbench/contracts"

import { fileStem } from "../release-files.ts"
import { signPersonTools } from "./list.ts"

export const PERSON_OUTPUT = join(import.meta.dirname, "..", "..", "artifacts", "person-tools")

export function personToolsStem(os: SignedFile["os"], arch: SignedFile["arch"]): string {
  return fileStem({ executable: "person-tools" }, os, arch)
}

export async function readBuiltPersonTools(os: SignedFile["os"], arch: SignedFile["arch"]): Promise<BuiltPersonDownload | undefined> {
  const file = join(PERSON_OUTPUT, personToolsStem(os, arch) + ".json")
  if (!existsSync(file)) return undefined
  const built = builtPersonDownloadSchema.parse(JSON.parse(await readFile(file, "utf8")))
  for (const part of Object.values(built)) {
    if (part.os !== os || part.arch !== arch) throw new Error(file + " is for another kind of computer")
  }
  return built
}

/** Package the list with this channel's signature. A local package without the models offers no download. */
export async function listPersonTools(desktop: string, key: KeyObject, released: boolean, os: SignedFile["os"], arch: SignedFile["arch"]): Promise<void> {
  const file = join(desktop, "dist", "main", PERSON_TOOLS_FILE)
  const built = await readBuiltPersonTools(os, arch)
  if (!built && released) throw new Error("A released Workbench needs artifacts/person-tools")
  if (built) await writeFile(file, JSON.stringify(signPersonTools(built, key)))
  else await rm(file, { force: true })
}
