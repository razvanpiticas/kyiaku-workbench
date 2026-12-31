import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { JobInput } from "./jobs.ts"
import { opened, seekTo } from "./open-recording.ts"
import { readPam } from "./read-pam.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

type Picture = JobInput<"compare">[number]["one"]
export interface Pixels {
  width: number
  height: number
  rgba: Uint8Array
}

/** Demux timestamps only. The picture visible between two frames is the earlier one. Decode that picture once, even for a run of moments in it. */
async function shownAt(path: string, times: number[], tools: Tools, signal: AbortSignal): Promise<number[]> {
  const first = times.reduce((a, b) => Math.min(a, b), Infinity)
  const last = times.reduce((a, b) => Math.max(a, b), 0)
  const slice = Math.max(0, first / 1000 - 1) + "%" + (last / 1000 + 1)
  const args = ["-v", "error", "-select_streams", "V:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", "-read_intervals", slice, ...opened(path)]
  const { output } = await runProgram({ file: tools.ffprobe, folder: tools.folder, args }, signal)
  const frames = output.toString().split("\n").map(line => Number.parseFloat(line) * 1000).filter(Number.isFinite).sort((a, b) => a - b)
  if (!frames.length) throw new Error("No pictures were found in this video.")
  return times.map(ms => {
    let before = 0, after = frames.length
    while (before + 1 < after) {
      const middle = Math.floor((before + after) / 2)
      if ((frames[middle] ?? Infinity) <= ms + 0.001) before = middle
      else after = middle
    }
    return Math.round(frames[before] ?? 0)
  })
}

/** At a frame's timestamp, find the last requested millisecond that has arrived. A balanced tree keeps a large list shallow. */
function latest(times: number[], from: number, to: number): string {
  if (from >= to) return String(times[from - 1] ?? -1)
  const middle = Math.floor((from + to) / 2)
  return "if(lt(round(t*1000)," + times[middle] + ")," + latest(times, from, middle) + "," + latest(times, middle + 1, to) + ")"
}

/**
 * Read a video once. Save a frame when a requested time falls after the preceding frame and through this one.
 * Naming by timestamp handles variable frame rates, repeated requests and two sides in different orders.
 */
async function selected(folder: string, path: string, moments: number[], tools: Tools, signal: AbortSignal): Promise<string[]> {
  const times = await shownAt(path, moments, tools, signal)
  const unique = [...new Set(times)].sort((a, b) => a - b)
  const selector = "select='gt(" + latest(unique, 0, unique.length) + ",if(isnan(prev_pts),-1,round(prev_pts*TB*1000)))'"
  await writeFile(join(folder, "select"), selector, { signal })
  const start = Math.max(0, (unique[0] ?? 0) - 1000)
  const args = ["-v", "error", "-threads", "4", "-copyts", ...start ? seekTo(start / 1000) : [], ...opened(path),
    "-map", "0:V:0", "-/filter:v", "select", "-frames:v", String(unique.length), "-pix_fmt", "rgba", "-fps_mode", "passthrough",
    "-threads", "3", "-c:v", "png", "-compression_level", "1", "-enc_time_base", "1:1000", "-f", "image2", "-frame_pts", "1", "%d.png"]
  await runProgram({ file: tools.ffmpeg, folder, args }, signal)
  const frames = (await readdir(folder)).filter(name => name.endsWith(".png")).map(name => Number(name.slice(0, -4))).sort((a, b) => a - b)
  const files = new Map<number, string>()
  let index = 0
  for (const time of unique) {
    while ((frames[index] ?? Infinity) < time) index += 1
    const at = frames[index]
    if (at === undefined) throw new Error("A moment is outside this video.")
    files.set(time, join(folder, at + ".png"))
  }
  return times.map(at => {
    const file = files.get(at)
    if (!file) throw new Error("A picture is missing.")
    return file
  })
}

/** Feed a series of painted or selected PNGs through one decoder. The pipe bounds memory even for very long lists. */
async function send(reader: RunningProgram, paths: string[], signal: AbortSignal): Promise<void> {
  try {
    for (const path of paths) await reader.give(await readFile(path, { signal }))
  } finally {
    await reader.finish()
  }
}

async function* decode(paths: string[], multiple: boolean, size: Pixels | undefined, tools: Tools, signal: AbortSignal): AsyncGenerator<Pixels> {
  const input = multiple
    ? ["-protocol_whitelist", "pipe", "-f", "image2pipe", "-c:v", "png", "-i", "pipe:0"]
    : ["-protocol_whitelist", "file", "-format_whitelist", "png_pipe,jpeg_pipe,webp_pipe,gif,apng,avif,mov", "-i", paths[0] ?? "", "-frames:v", "1"]
  const scale = size ? ["-vf", "scale=" + size.width + ":" + size.height + ":flags=lanczos"] : []
  const args = ["-v", "error", "-threads", "2", ...input, ...scale, "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-c:v", "pam", "-f", "image2pipe", "pipe:1"]
  const reader = new RunningProgram({ file: tools.ffmpeg, folder: tools.folder, args }, signal)
  const sent = multiple ? send(reader, paths, signal) : reader.finish()
  sent.catch(() => undefined)
  try {
    let count = 0
    for await (const { width, height, bytes } of readPam(reader, 4)) {
      if (size && (size.width !== width || size.height !== height)) throw new Error("The pictures changed size.")
      yield { width, height, rgba: bytes }
      count += 1
    }
    await sent
    if (count !== paths.length) throw new Error("Missing pictures.")
  } finally {
    await reader.stop()
    await sent.catch(() => undefined)
  }
}

export async function* comparisonFrames(pictures: Picture[], size: Pixels | undefined, tools: Tools, signal: AbortSignal): AsyncGenerator<Pixels> {
  const first = pictures[0]
  if (!first) return
  const times = pictures.flatMap(picture => picture.atMs === undefined ? [] : [picture.atMs])
  const folder = times.length ? await mkdtemp(join(tmpdir(), "workbench-comparison-")) : undefined
  try {
    const paths = folder ? await selected(folder, first.path, times, tools, signal) : pictures.map(picture => picture.path)
    const single = paths.every(path => path === paths[0])
    if (single) {
      for await (const pixels of decode(paths.slice(0, 1), false, size, tools, signal)) {
        for (const _picture of pictures) yield pixels
      }
    } else {
      yield* decode(paths, true, size, tools, signal)
    }
  } finally {
    if (folder) await rm(folder, { force: true, recursive: true })
  }
}
