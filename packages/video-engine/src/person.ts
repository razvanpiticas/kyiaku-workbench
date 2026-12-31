import { readFile } from "node:fs/promises"

import { beginsAnew, cutOut, shownTo, steady, withoutFlash, type LastPicture, type Matte, type Picture } from "./cut-out.ts"
import type { JobInput, JobNews } from "./jobs.ts"
import { HDR_TO_NORMAL } from "./normal-colour.ts"
import { opened } from "./open-recording.ts"
import { PersonModels } from "./person-models.ts"
import { readPam } from "./read-pam.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

type Cut = JobInput<"person">
const FIRST_MEASURE = 10

function reading(job: Cut, tools: Tools, signal: AbortSignal): RunningProgram {
  const input = job.photograph
    ? ["-protocol_whitelist", "pipe", "-format_whitelist", "png_pipe,jpeg_pipe,webp_pipe", "-i", "pipe:0", "-frames:v", "1"]
    : [...opened(job.path), "-vf", [...job.isHdr ? [HDR_TO_NORMAL] : [], "fps=" + job.frameRate].join(",")]
  const args = ["-v", "error", ...input, "-map", "0:V:0", "-pix_fmt", "rgb24", "-c:v", "pam", "-f", "image2pipe", "pipe:1"]
  return new RunningProgram({ file: tools.ffmpeg, args, folder: tools.folder, givesWay: true }, signal)
}

function writing(job: Cut, picture: Picture, tools: Tools, signal: AbortSignal): RunningProgram {
  const size = picture.width + "x" + picture.height
  const output = job.photograph
    ? ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"]
    : ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "16", "-qmax", "16", "-cpu-used", "0", "-row-mt", "1", "-auto-alt-ref", "0", "-f", "webm"]
  const args = [
    "-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", size,
    "-framerate", String(job.frameRate), "-i", "pipe:0", "-an", ...output, job.file,
  ]
  return new RunningProgram({ file: tools.ffmpeg, args, folder: tools.folder, givesWay: true }, signal)
}

/** Hold one picture for the check against both neighbours. A cut ends the run with the previous picture. */
export async function cutOutPerson(job: Cut, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"person">) => void): Promise<void> {
  const models = new PersonModels(job.models, job.photograph, job.useCpu)
  let reader: RunningProgram | undefined
  let writer: RunningProgram | undefined
  let previous: { picture: Picture, matte: Matte } | undefined
  let prior: Float32Array | undefined
  let last: LastPicture | undefined
  let count = 0
  const frames = job.photograph ? 1 : Math.max(1, Math.round(job.lengthMs * job.frameRate / 1000))
  const began = performance.now()
  try {
    reader = reading(job, tools, signal)
    if (job.photograph) await reader.give(await readFile(job.path, { signal }))
    const done = reader.finish()
    done.catch(() => undefined)
    for await (const { width, height, bytes } of readPam(reader, 3)) {
      const picture = { width, height, rgb: bytes }
      signal.throwIfAborted()
      const canvas = shownTo(models.size, picture)
      const matte = await models.matte(canvas)
      signal.throwIfAborted()
      const follows = previous && !beginsAnew(matte, previous.matte)
      writer ??= writing(job, picture, tools, signal)
      if (previous) {
        if (picture.width !== previous.picture.width || picture.height !== previous.picture.height) throw new Error("The clip changed size.")
        if (follows) {
          steady(matte, previous.matte, await models.movement(previous.matte, matte))
          if (prior) withoutFlash(prior, previous.matte.alpha, matte.alpha)
        }
        const rgba = cutOut(previous.picture, previous.matte, last)
        await writer.give(rgba)
        last = follows ? { picture: previous.picture, rgba } : undefined
        prior = follows ? previous.matte.alpha : undefined
      }
      previous = { picture, matte }
      count++
      const secondsLeft = count < FIRST_MEASURE ? null : Math.max(0, Math.ceil((frames - count) * (performance.now() - began) / count / 1000))
      tell({ share: Math.min(0.99, count / frames), secondsLeft })
    }
    await done
    if (!writer || !previous) throw new Error("The file holds no pictures.")
    await writer.give(cutOut(previous.picture, previous.matte, last))
    await writer.finish()
    tell({ share: 1, secondsLeft: 0 })
  } finally {
    await Promise.allSettled([reader?.stop(), writer?.stop(), models.close()])
  }
}
