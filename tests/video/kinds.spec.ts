import { readdir } from "node:fs/promises"
import { join } from "node:path"

import { FILE_ENCODINGS, type Encoding, type ExportOrder, type PictureForm } from "@workbench/contracts"
import type { JobHears } from "@workbench/video-engine"

import { runProgram } from "../../packages/video-engine/src/run-program.ts"
import type { Tools } from "../../packages/video-engine/src/tools.ts"
import { expect, test, type DrawnStretch } from "./engine.ts"

const width = 128
const height = 96
const count = 20
const frames = 3 * count
const points = width * height
const kinds = ["Mp4", "Mp4FullColour", "Mp4Hdr", "Mov", "WebM", "Gif", "Pictures"] as const

function picture(form: PictureForm, index: number): Uint8Array {
  const level = 30 + index * 3
  switch (form) {
    case "Nv12":
    case "I444": {
      const bytes = new Uint8Array(points * (form === "Nv12" ? 1.5 : 3))
      return bytes.fill(level, 0, points).fill(128, points)
    }
    case "I420P10": {
      const values = new Uint16Array(points * 1.5)
      values.fill(level * 4, 0, points).fill(512, points)
      return new Uint8Array(values.buffer)
    }
    case "Bgra": {
      const pixels = new Uint8Array(points * 4)
      for (let at = 0; at < points; at++) pixels.set([level, 150, 210, at % width < 40 ? 0 : 255], at * 4)
      return pixels
    }
  }
}

async function probe({ ffprobe, folder }: Tools, video: string): Promise<string> {
  const args = ["-v", "error", "-count_packets", "-show_streams", "-i", video]
  const { output } = await runProgram({ file: ffprobe, args, folder }, new AbortController().signal)
  return output.toString()
}

const codecs: Record<Encoding, string> = { Mp4: "h264", Mp4Hdr: "av1", Mp4FullColour: "h264", Mov: "prores", WebM: "vp9", Gif: "gif", Pictures: "png" }
for (const encoding of kinds) test(encoding + " in three stretches", async ({ tools, engine, folder }) => {
  const { form, sound, ending } = FILE_ENCODINGS[encoding]
  // Each join of a film with sound falls between whole milliseconds.
  const frameRate = sound ? 29.97 : 25
  const lengthMs = sound ? frames * 1001 / 30 : frames * 1000 / frameRate
  const kind: ExportOrder["kind"] = encoding === "Mp4FullColour" || encoding === "Mp4Hdr" ? "Mp4" : encoding
  const isSeeThrough = kind === "Mov" || kind === "WebM" || kind === "Pictures"
  const pictures = { width, height, frameRate, kind, isFullColour: encoding === "Mp4FullColour", isHdr: encoding === "Mp4Hdr", pictures: { form, isSeeThrough } }
  const stretches: DrawnStretch[] = []
  for (let n = 0; n < 3; n++) {
    const file = join(folder, "stretch ' " + n)
    const comesAs = { kind: "Pictures" as const, bitsPerSecond: 2_000_000 }
    const pieces = Array.from({ length: count }, (_, i) => picture(form, n * count + i))
    stretches.push(await engine.stretch({ file, pictures, frames: count, comesAs }, pieces))
  }
  const video = join(folder, "show" + ending)
  let file = join(folder, "sound")
  const job = {
    video, frames, frameRate, lines: [], subtitles: null, sounds: Number(sound), encoding,
    pictures: stretches.map(({ frames }) => ({ frames, uses: frames })),
  }
  const told: JobHears<"film">[] = stretches.map((stretch, index) => ({ kind: "There", what: "Picture", index, ...stretch }))
  if (sound) {
    const path = join(folder, "noise.wav")
    const args = ["-v", "error", "-f", "lavfi", "-i", "anoisesrc=seed=17:color=white:r=48000:amplitude=0.25:d=3", "-ac", "2", "-c:a", "pcm_f32le", path]
    await runProgram({ file: tools.ffmpeg, args, folder }, new AbortController().signal)
    const [written] = await engine.sound(file, {
      sound: [{ path, kind: "Sound", track: 0, startMs: 0, endMs: lengthMs, atMs: 0, lines: [] }],
      encoding, lengthMs, loudness: { liftDb: 0, lufs: -14, peakDb: -1 },
    })
    if (!written) throw new Error("Missing sound part")
    file = written.file
    told.push({ kind: "There", what: "Sound", index: 0, ...written })
  }
  await engine.do(encoding === "Mp4" ? "film" : "join", job, undefined, undefined, told)
  const places = stretches.map((stretch, i) => ({
    picture: i * count, count, from: { kind: "Stretch" as const, file: stretch.file },
    ...sound && { sound: { file, startsMs: 0 } },
  }))
  const check = () => engine.do("check", { video, frames, frameRate, places, encoding })
  expect(await check()).toEqual({ isRight: true })
  const second = places[1]
  if (!second || !stretches[0]) throw new Error("Missing test stretch")
  second.from.file = stretches[0].file
  expect(await check()).toEqual({ isRight: false, places: [1] })
  if (kind === "Pictures") {
    const names = await readdir(video)
    expect(names).toHaveLength(frames)
    expect(names.sort().at(-1)).toBe("000060.png")
  }
  const path = kind === "Pictures" ? join(video, "%06d.png") : video
  const seen = await probe(tools, path)
  expect(seen).toContain("codec_name=" + codecs[encoding])
  expect(seen).toContain("nb_read_packets=60")
  if (kind === "Mp4" || kind === "Mov") {
    const args = ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", path]
    const { output } = await runProgram({ file: tools.ffprobe, args, folder }, new AbortController().signal)
    const times = output.toString().trim().split(/\r?\n/).map(line => Number.parseFloat(line)).sort((a, b) => a - b)
    expect(times).toHaveLength(frames)
    // The part files count in whole milliseconds. The finished file must put each picture back on the film clock.
    const errors = times.map((at, index) => Math.abs(at - index * 1001 / 30_000))
    expect.soft(Math.max(...errors)).toBeLessThan(0.000001)
    const audio = seen.split("codec_type=audio")[1]?.split("[/STREAM]")[0]
    expect.soft(audio).toContain("duration_ts=" + Math.round(lengthMs * 48))
  }
  if (sound) {
    const args = ["-hide_banner", "-nostats", "-i", path, "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"]
    const { log } = await runProgram({ file: tools.ffmpeg, args, folder }, new AbortController().signal)
    const [, lufs, peak] = /I:\s+(\S+) LUFS[^]*Peak:\s+(\S+) dBFS/.exec(log) ?? []
    expect(Math.abs(Number(lufs) + 14), encoding + " " + lufs + " LUFS").toBeLessThanOrEqual(0.5)
    expect(Number(peak)).toBeLessThanOrEqual(-1)
    expect(seen).toContain("codec_name=" + (kind === "Mov" ? "pcm_s24le" : kind === "WebM" ? "opus" : "aac"))
    expect(seen).toContain("color_space=" + (pictures.isHdr ? "bt2020nc" : "bt709"))
  }
  if (encoding === "Mp4FullColour") expect(seen).toContain("pix_fmt=yuv444p")
  if (pictures.isHdr) {
    expect(seen).toContain("color_transfer=smpte2084")
    expect(seen).toContain("max_content=" + String(stretches.at(-1)?.light?.maxCll))
    expect(seen).toContain("max_average=" + String(stretches.at(-1)?.light?.maxFall))
    const copy = join(folder, "hdr")
    await engine.do("copy", { path: video, folder: copy, fromPart: 0, untilPart: 1, kind: "Hdr", isHdr: true, givesWay: false })
    const seenCopy = await probe(tools, join(copy, "0.mkv"))
    expect(seenCopy).toContain("color_transfer=smpte2084")
    expect(seenCopy).toContain("pix_fmt=yuv420p10le")
    expect(seenCopy).toContain("nb_read_packets=60")
  }
  if (isSeeThrough) {
    const args = ["-v", "error", ...kind === "WebM" ? ["-c:v", "libvpx-vp9"] : [], "-i", path, "-frames:v", "1", "-vf", "alphaextract", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"]
    const { output } = await runProgram({ file: tools.ffmpeg, args, folder }, new AbortController().signal)
    expect(output[0]).toBeLessThan(5)
    expect(output[width - 1]).toBeGreaterThan(250)
  }
})
