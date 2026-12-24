import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { VIDEO_TOOLS_PARTS_FILE, videoToolsPartsSchema } from "@workbench/contracts"

/** The programs of the installed video tools, by their paths. */
export interface Tools {
  /** Where the programs run. */
  readonly folder: string
  readonly ffmpeg: string
  readonly ffprobe: string
  /** The speech program and its models. The models are named from the folder. */
  readonly speech: SpeechTools
}

interface SpeechTools {
  readonly program: string
  readonly model: string
  /** What the program calls the parts of this model that know when a word is said. */
  readonly wordTimes: string
  readonly voiceDetection: string
}

/** @param folder One version of the video tools. */
export async function readTools(folder: string): Promise<Tools> {
  const parts = videoToolsPartsSchema.parse(JSON.parse(await readFile(join(folder, VIDEO_TOOLS_PARTS_FILE), "utf8")))
  return {
    folder, ffmpeg: join(folder, parts.ffmpeg), ffprobe: join(folder, parts.ffprobe),
    speech: { program: join(folder, parts.whisper), model: parts.model.file, wordTimes: parts.model.wordTimes, voiceDetection: parts.voiceDetection },
  }
}
