import { z } from "zod"

import type { JobInput } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import { whole } from "./sound-levels.ts"
import type { Tools } from "./tools.ts"

/** The kinds of sound that a page decodes itself, by ffmpeg's names. Apple's lossless one isn't among them. */
const READ_BY_PAGES = /^(aac|mp3|vorbis|opus|flac|pcm_\w+)$/

const probeSchema = z.object({ streams: z.tuple([z.object({ codec_name: z.string() })]) })

/** Writes a song without loss as FLAC in Matroska, in which a page can begin anywhere. Answers false when a page reads the song as it is. */
export async function writeReadable({ path, file }: JobInput<"readable">, tools: Tools, signal: AbortSignal): Promise<boolean> {
  const song = opened(path, "Sound")
  const { output } = await runProgram({ file: tools.ffprobe, args: ["-v", "error", "-print_format", "json", "-select_streams", "a:0", "-show_entries", "stream=codec_name", ...song], folder: tools.folder }, signal)
  const { streams: [{ codec_name: codec }] } = probeSchema.parse(JSON.parse(output.toString("utf8")))
  if (READ_BY_PAGES.test(codec)) return false
  await whole([file], async ([part]) => {
    await new RunningProgram({ file: tools.ffmpeg, args: ["-v", "error", "-y", ...song, "-map", "0:a:0", "-c:a", "flac", "-f", "matroska", part], folder: tools.folder }, signal).finish()
  })
  return true
}
