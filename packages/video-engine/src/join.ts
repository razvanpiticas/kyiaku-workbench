import { rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import { z } from "zod"

import { makeSound } from "./film-sound.ts"
import type { JobInput } from "./jobs.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import { srtOf, vttOf } from "./subtitle-files.ts"
import type { Tools } from "./tools.ts"

type FinishJob = JobInput<"finish">

const SOUND_FILE = "sound.m4a"
const LIST_FILE = "stretches.txt"
/** The sound takes about as long as the joining. */
const SOUND_SHARE = 0.5
/** How far ffmpeg is, in microseconds of the film. */
const PROGRESS = /^out_time_us=(\d+)$/gm

const picturesSchema = z.object({ streams: z.tuple([z.object({ nb_frames: z.coerce.number().int() })]) })

/** Makes the finished file and its subtitles from the stretches, which lie in one folder. The pictures aren't encoded again. */
export async function finishFilm(job: FinishJob, tools: Tools, signal: AbortSignal, onShare: (share: number) => void): Promise<void> {
  const { stretches: [first], stretches, video, subtitles, lines, lengthMs, frames } = job
  if (first === undefined) throw new Error("A film without a stretch can't be joined")
  const folder = dirname(first)
  const [sound, list] = [join(folder, SOUND_FILE), join(folder, LIST_FILE)]
  await makeSound(job, sound, tools, signal, share => onShare(share * SOUND_SHARE))
  // The files are named from the folder of the list, so no name has to be escaped.
  await writeFile(list, stretches.map(file => `file '${basename(file)}'\n`).join(""))
  const program = new RunningProgram({
    file: tools.ffmpeg, folder,
    args: [
      "-hide_banner", "-loglevel", "error", "-y", "-progress", "pipe:1", "-f", "concat", "-safe", "0", "-i", list, "-i", sound,
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", "-f", "mp4", video,
    ],
  }, signal)
  program.output.on("data", (text: Buffer) => {
    const doneMs = Math.max(0, ...[...text.toString("utf8").matchAll(PROGRESS)].map(([, us]) => Number(us) / 1000))
    if (doneMs > 0) onShare(SOUND_SHARE + (1 - SOUND_SHARE) * Math.min(1, doneMs / lengthMs))
  })
  await program.finish()
  await rm(sound)
  const joined = await picturesIn(video, tools, signal)
  if (joined !== frames) throw new Error(`The film has ${joined} pictures in place of ${frames}`)
  if (subtitles) {
    await writeFile(subtitles.srt, srtOf(lines))
    await writeFile(subtitles.vtt, vttOf(lines))
  }
}

/** How many pictures a finished file names in its head. */
async function picturesIn(video: string, tools: Tools, signal: AbortSignal): Promise<number> {
  const args = ["-v", "error", "-print_format", "json", "-select_streams", "v", "-show_entries", "stream=nb_frames", video]
  const { output } = await runProgram({ file: tools.ffprobe, args, folder: tools.folder }, signal)
  return picturesSchema.parse(JSON.parse(output.toString("utf8"))).streams[0].nb_frames
}
