import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"

import { VIDEO_TOOLS_PARTS_FILE, videoToolsPartsSchema } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import type { BroughtSample } from "../../application/editor/sample.ts"
import { readHeardParts } from "./heard-words-store.ts"

/** Its name in the folder of the video editor. */
const SAMPLE_FOLDER = "sample"
/** What the founder sees it called. */
const SAMPLE_NAME = "Three things that make any video better.mp4"

/**
 * Takes the sample out of the installed video tools. The file is copied first: projects are made from it, and the tools can be
 * updated or removed. Another sample of later tools goes beside it.
 *
 * @param folder The folder of the video editor.
 * @param tools The folder of the installed tools.
 */
export async function bringSample(folder: string, tools: string): Promise<BroughtSample> {
  const { sample } = videoToolsPartsSchema.parse(JSON.parse(await readFile(join(tools, VIDEO_TOOLS_PARTS_FILE), "utf8")))
  const from = join(tools, sample.file)
  const path = join(folder, SAMPLE_FOLDER, await fingerprintOf(from), SAMPLE_NAME)
  if (await sizeOf(path) !== await sizeOf(from)) await writeWhole(path, await readFile(from))
  return { path, heard: await readHeardParts(join(tools, sample.heard)), levels: join(tools, sample.levels) }
}

/** Nothing when no file is there. */
async function sizeOf(path: string): Promise<number | undefined> {
  return (await stat(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }))?.size
}
