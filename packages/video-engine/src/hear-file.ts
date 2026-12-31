import { readFile } from "node:fs/promises"
import { join } from "node:path"

import type { HeardPart } from "@workbench/contracts"

import { hearRecording } from "./hear-recording.ts"
import { readRecording } from "./read-recording.ts"
import { writeSound } from "./sound-levels.ts"
import { readTools } from "./tools.ts"
import { WhisperListener } from "./whisper-listener.ts"

interface HeardFile {
  readonly heard: readonly HeardPart[]
  /** How loud it is, one byte for each 10 ms. */
  readonly levels: Uint8Array
}

/**
 * Hears the first sound of a video as Workbench does after it was added, all in one go.
 *
 * @param work A folder for what is needed meanwhile.
 */
export async function hearFile(path: string, toolsFolder: string, { work, threads }: { readonly work: string, readonly threads: number }, signal: AbortSignal): Promise<HeardFile> {
  const tools = await readTools(toolsFolder)
  const { lengthMs, soundTracks: [first] } = await readRecording(path, tools, signal)
  if (!first) throw new Error("Nothing can be heard in a video without sound")
  const files = { heard: join(work, "heard"), levels: join(work, "levels") }
  await writeSound({ path, kind: "Recording", track: first.index, ...files }, tools, signal)
  const heard: HeardPart[] = []
  await hearRecording({ ...files, lengthMs, language: "auto", after: -1 }, new WhisperListener({ ...tools.speech, folder: tools.folder, threads }), signal, part => { heard.push(part) })
  return { heard, levels: await readFile(files.levels) }
}
