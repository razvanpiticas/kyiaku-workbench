import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { builtVideoToolsSchema, type BuiltVideoTools, type SignedVideoTools } from "@workbench/contracts"

import { fileStem } from "../release-files.ts"

/** The archive and what its build says about it stand here, and the tools themselves in `TOOLS`. Git ignores all of it. */
export const VIDEO_TOOLS_OUTPUT = join(import.meta.dirname, "..", "..", "artifacts", "video-tools")
export const TOOLS = join(VIDEO_TOOLS_OUTPUT, "video-tools")

/** The start of the file names of one computer's tools: "video-tools-win-x64". */
export function videoToolsStem(os: SignedVideoTools["os"], arch: SignedVideoTools["arch"]): string {
  return fileStem({ executable: "video-tools" }, os, arch)
}

/** What the last build here says about the tools for one kind of computer. Nothing when it never ran. */
export async function readBuiltVideoTools(os: SignedVideoTools["os"], arch: SignedVideoTools["arch"]): Promise<BuiltVideoTools | undefined> {
  const file = join(VIDEO_TOOLS_OUTPUT, `${videoToolsStem(os, arch)}.json`)
  if (!existsSync(file)) return undefined
  const built = builtVideoToolsSchema.parse(JSON.parse(await readFile(file, "utf8")))
  if (built.os !== os || built.arch !== arch) throw new Error(`${file} is for another kind of computer`)
  return built
}
