import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FILE_ENCODINGS, type Encoding } from "@workbench/contracts"

import { JOINED_SOUND } from "./export-kinds.ts"
import type { FilmParts } from "./film-parts.ts"
import { exactRate, type ExactRate } from "./frame-rate.ts"
import type { JobInput, JobNews } from "./jobs.ts"
import { writeLight } from "./mp4-table.ts"
import { runProgram } from "./run-program.ts"
import { RATE } from "./sound-lanes.ts"
import type { Tools } from "./tools.ts"

type Joined = Exclude<Encoding, "Mp4">
type Job = JobInput<"join">
type News = JobNews<"join">
const LIST = ["-protocol_whitelist", "file", "-f", "concat", "-safe", "0", "-i"]
const PALETTE = "split[all][sample];[sample]palettegen=reserve_transparent=0[colours];[all][colours]paletteuse=dither=sierra2_4a"
const MS_PER_SECOND = 1000

/** The Matroska parts round to milliseconds. MOV and MP4 can place each packet back on the exact film clock. */
function formatsAt({ pictures, seconds }: ExactRate): Record<Joined, readonly string[]> {
  const clock = ["-bsf:v", `setts=time_base=${seconds}/${pictures}:duration=${MS_PER_SECOND * seconds / pictures}`, "-movie_timescale", String(RATE)]
  return {
    Mp4FullColour: [...clock, ...JOINED_SOUND.Aac, "-f", "mp4"],
    Mp4Hdr: [...clock, ...JOINED_SOUND.Aac, "-f", "mp4"],
    WebM: [...JOINED_SOUND.Opus, "-f", "webm"],
    Mov: [...clock, "-c:a", "copy", "-f", "mov"],
    Gif: ["-vf", PALETTE, "-loop", "0", "-f", "gif"],
    Pictures: ["-f", "image2"],
  }
}

/** Workbench chooses every path. Quote it as a single name in the list even when the folder itself contains a quote. */
function entry(file: string): string {
  if (/[\r\n]/.test(file)) throw new Error("A part's path has a line break")
  return "file 'file:" + file.replaceAll("'", "'\\''") + "'\n"
}

/** Waits for the final parts, verifies each against what wrote it and copies the pictures without another encode. */
export async function joinFilm(kind: Joined, job: Job, parts: FilmParts, tools: Tools, signal: AbortSignal, tell: (news: News) => void): Promise<void> {
  const { sounds, pictures, video } = job
  if (FILE_ENCODINGS[kind].sound !== (sounds > 0)) throw new Error("This film has the wrong number of sound parts")
  const rate = exactRate(job.frameRate)
  const pages = await mkdtemp(join(tmpdir(), "workbench-film-"))
  const images = join(pages, "pictures.txt")
  const audio = join(pages, "sound.txt")
  try {
    let list = ""
    let bytes = 0
    const light = { maxCll: 0, maxFall: 0 }
    for (const [index, { frames, uses, copied }] of pictures.entries()) {
      if (copied || uses > frames) throw new Error("Only whole stretches can be joined")
      const part = await parts.file({ what: "Picture", index }, signal)
      const seconds = uses * rate.seconds / rate.pictures
      list += entry(part.file) + "duration " + seconds + "\n"
      if (frames > uses) list += "outpoint " + seconds + "\n"
      bytes += part.bytes
      if (part.light) {
        light.maxCll = Math.max(light.maxCll, part.light.maxCll)
        light.maxFall = Math.max(light.maxFall, part.light.maxFall)
      }
    }
    await writeFile(images, list)
    if (sounds) {
      let heard: string
      let length: number
      do {
        parts.begin()
        heard = ""
        length = 0
        for (let index = 0; index < sounds; index++) {
          const part = await parts.file({ what: "Sound", index }, signal)
          heard += entry(part.file)
          length += part.bytes
        }
      } while (parts.isOutdated)
      await writeFile(audio, heard)
      bytes += length
    }
    if (kind === "Pictures") await mkdir(video)
    const target = kind === "Pictures" ? join(video, "%06d.png") : video
    const args = [
      "-v", "error", "-y", ...LIST, images, ...sounds ? [...LIST, audio] : [],
      "-map", "0:v:0", ...sounds ? ["-map", "1:a:0"] : [],
      ...kind === "Gif" ? ["-fps_mode", "passthrough"] : ["-c:v", "copy"],
      ...formatsAt(rate)[kind], target,
    ]
    await runProgram({ file: tools.ffmpeg, args, folder: tools.folder }, signal)
    if (kind === "Mp4Hdr") await writeLight(video, light)
    tell({ kind: "Wrote", bytes })
  } finally {
    await Promise.all([images, audio].map(file => rm(file, { force: true })))
    await rmdir(pages)
  }
}
