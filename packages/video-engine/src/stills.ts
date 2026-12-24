import { rename, rm, stat } from "node:fs/promises"

import { run } from "@workbench/programs"

import { HDR_TO_NORMAL } from "./normal-colour.ts"
import { opened } from "./open-recording.ts"
import type { Tools } from "./tools.ts"

/** As high as a row of the timeline, on a screen with two pixels for each. */
const HEIGHT = 84

interface Still {
  readonly path: string
  readonly atMs: number
  readonly isHdr: boolean
  readonly file: string
}

/** Writes a small picture of one moment. */
export async function writeStill(still: Still, tools: Tools, signal: AbortSignal): Promise<void> {
  const part = `${still.file}.part`
  try {
    // After the last picture has begun no other one comes. The one before is near enough then.
    const reason = await draw(still, part, [], tools, signal) && await draw(still, part, ["-noaccurate_seek"], tools, signal)
    if (reason !== undefined) throw new Error(`There is no picture at ${still.atMs} ms: ${reason}`)
    await rename(part, still.file)
  } finally {
    await rm(part, { force: true })
  }
}

/** Answers why there is no picture, or nothing when there is one. */
async function draw({ path, atMs, isHdr }: Still, part: string, how: readonly string[], tools: Tools, signal: AbortSignal): Promise<string | undefined> {
  const filters = [...isHdr ? [HDR_TO_NORMAL] : [], `scale=-2:${HEIGHT}:out_range=pc`]
  // The time is the recording's own, as every other part of the editor counts it. To its beginning nothing is sought: a file
  // that was cut off gives no picture after that.
  const from = atMs === 0 ? [] : ["-seek_timestamp", "1", "-ss", String(atMs / 1000), ...how]
  const args = ["-v", "error", "-y", ...from, ...opened(path), "-map", "0:V:0", "-frames:v", "1", "-vf", filters.join(","), "-q:v", "4", "-f", "mjpeg", part]
  const { code, stderr } = await run({ file: tools.ffmpeg, args, env: process.env, cwd: tools.folder, endsWithUs: true }, signal)
  const isDrawn = code === 0 && await stat(part).then(({ size }) => size > 0, () => false)
  return isDrawn ? undefined : `${code} ${stderr}`
}
