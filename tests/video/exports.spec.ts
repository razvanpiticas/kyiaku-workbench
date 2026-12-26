import { createHash } from "node:crypto"
import { access, copyFile, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { run } from "@workbench/programs"

import { writeSoundPart } from "../../packages/video-engine/src/sound-part.ts"
import type { Tools } from "../../packages/video-engine/src/tools.ts"
import { expect, test, type DrawnStretch, type Engine } from "./engine.ts"
import { marksOf } from "./flash-and-beep.ts"

/** Two seconds of a clock, from its third on, as Workbench's page drew and encoded them on a video chip. */
const CHIP = join(import.meta.dirname, "..", "fixtures", "chip-stretch.h264")
const PICTURES = { width: 640, height: 360, frameRate: 30 }
/** What the square in the corner says of a clock's picture: white for the first tenth of every second. */
const CORNER = "drawbox=x=iw*3/4:y=ih*3/4:w=iw/4:h=ih/4:t=fill"
const clock = (seconds: number) => ["-f", "lavfi", "-i", `testsrc2=size=640x360:rate=30:duration=${seconds},${CORNER}:color=black,${CORNER}:color=white:enable='lt(mod(t,1),0.0999)',scale=out_color_matrix=bt709:out_range=tv,format=nv12`]
const BEEPS = ["-f", "lavfi", "-i", "aevalsrc='if(lt(mod(t,1),0.1),0.5*sin(2*PI*1000*t),0)':sample_rate=48000:duration=20"]

async function ffmpegDoes({ ffmpeg }: Tools, folder: string, ...args: readonly string[]): Promise<string> {
  const { code, stdout, stderr } = await run({ file: ffmpeg, args: ["-v", "error", "-y", ...args], env: process.env, cwd: folder }, new AbortController().signal)
  expect(code, stderr).toBe(0)
  return stdout
}

/** A deep tone, so low that only a break in it would be heard, with a beep in every second. */
const TONE_AND_BEEPS = "aevalsrc='0.01*sin(2*PI*100*t)+if(lt(mod(t,1),0.1),0.3*sin(2*PI*1000*t),0)':sample_rate=48000:duration=130"

/** What each picture of a file looks like once it is decoded, in their order. */
async function looksOf(tools: Tools, folder: string, file: string): Promise<string[]> {
  const listed = await ffmpegDoes(tools, folder, "-i", file, "-map", "0:v:0", "-f", "framemd5", "-")
  return listed.split(/\r?\n/).filter(line => line !== "" && !line.startsWith("#")).map(line => line.split(",").at(-1)?.trim() ?? "")
}

/** One stretch of the chip's, one of whole pictures that x264 encoded, and one of an encoder of the recording program. */
async function threeKinds(engine: Engine, tools: Tools, folder: string): Promise<DrawnStretch[]> {
  await ffmpegDoes(tools, folder, ...clock(2), "-f", "rawvideo", "whole")
  await ffmpegDoes(tools, folder, ...clock(2), "-c:v", "libopenh264", "-b:v", "2M", "-g", "60", "-slices", "4", "phone.h264")
  const [whole, phone, chip] = await Promise.all([join(folder, "whole"), join(folder, "phone.h264"), CHIP].map(file => readFile(file)))
  if (!whole || !phone || !chip) throw new Error("A stretch is missing")
  const size = PICTURES.width * PICTURES.height * 1.5
  const encoded = (name: string, bytes: Buffer) => engine.stretch({ file: join(folder, name), pictures: PICTURES, frames: 60, comesAs: { kind: "Encoded" } }, [bytes.subarray(0, 70_001), bytes.subarray(70_001)])
  return [
    await encoded("0.h264", chip),
    await engine.stretch({ file: join(folder, "1.h264"), pictures: PICTURES, frames: 60, comesAs: { kind: "Pictures", bitsPerSecond: 2_000_000 } }, Array.from({ length: 60 }, (_, at) => whole.subarray(at * size, (at + 1) * size))),
    await encoded("2.h264", phone),
  ]
}

test("one file holds the pictures of any encoders, each at its place and as it was, with the sound beside it to the end", async ({ engine, tools, folder }) => {
  const [chip, x264, phone] = await threeKinds(engine, tools, folder)
  if (!chip || !x264 || !phone) throw new Error("A stretch is missing")
  expect(chip.sha256).toBe(createHash("sha256").update(await readFile(CHIP)).digest("hex"))
  const beeps = join(folder, "beeps.mkv")
  await ffmpegDoes(tools, folder, ...BEEPS, "-c:a", "flac", beeps)
  // Two of the same chip after each other, the ends that a run of a recording leaves out, and a mix that no order of encoders repeats.
  const stretches = [chip, x264, { ...chip, uses: 57 }, phone, x264, { ...phone, uses: 58 }, chip, { ...x264, uses: 59 }]
  const frames = stretches.reduce((sum, { uses = 60 }) => sum + uses, 0)
  const video = join(folder, "film.mp4")
  const lengthMs = frames / 30 * 1000
  const sound = [{ path: beeps, kind: "Recording" as const, track: 0, startMs: 0, endMs: Math.round(lengthMs), atMs: 0 }]
  await engine.film({ stretches, sound, loudness: undefined, lengthMs, video, subtitles: null, frames, frameRate: 30, lines: [] })

  const own = new Map(await Promise.all([chip, x264, phone].map(async stretch => [stretch.file, await looksOf(tools, folder, stretch.file)] as const)))
  const meant = stretches.flatMap(({ file, uses = 60 }) => own.get(file)?.slice(0, uses) ?? [])
  expect(meant).toHaveLength(frames)
  expect(await looksOf(tools, folder, video)).toEqual(meant)

  const { flashes, beeps: heard } = await marksOf(tools.ffmpeg, video, 30)
  let first = 0
  const starts = stretches.flatMap(({ uses = 60 }) => {
    const own = [first, first + 30]
    first += uses
    return own
  })
  expect(flashes.map(at => Math.round(at * 30))).toEqual(starts)
  // The sound has a beep in each second, whatever is seen then.
  expect(heard).toHaveLength(Math.ceil(lengthMs / 1000))
  for (const [second, at] of heard.entries()) expect(Math.abs(at - second), `the beep in second ${second}`).toBeLessThan(0.02)

  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=codec_type,start_time,duration,nb_frames,has_b_frames,color_range", video], env: process.env, cwd: folder }, new AbortController().signal)
  const [pictures = "", heardToo = ""] = stdout.trim().split(/\r?\n/)
  expect(pictures).toBe(`video,0,tv,0.000000,${(frames / 30).toFixed(6)},${frames}`)
  expect(Math.abs(Number(heardToo.split(",")[2]) - frames / 30)).toBeLessThan(1024 / 48_000)
})

test("the sound of a longer film is made in parts that nobody hears, stays beside the picture, is as loud as it should be, and is the same before a cut", async ({ engine, tools, folder }) => {
  const path = join(folder, "tone.mkv")
  await ffmpegDoes(tools, folder, "-f", "lavfi", "-i", TONE_AND_BEEPS, "-c:a", "flac", path)
  const heard = (startMs: number, endMs: number, atMs: number) => ({ path, kind: "Recording" as const, track: 0, startMs, endMs, atMs, lines: [] })
  // What the page reckoned is far off, on purpose.
  const film = { loudness: { liftDb: -6, lufs: -14, peakDb: -1 }, video: join(folder, "film.mp4") }
  const pictures = { width: 160, height: 90, frameRate: 10 }
  const stretch = await engine.stretch({ file: join(folder, "0.h264"), pictures, frames: 1_300, comesAs: { kind: "Pictures", bitsPerSecond: 100_000 } }, Array.from({ length: 1_300 }, () => new Uint8Array(160 * 90 * 1.5).fill(128)))
  const whole = { ...film, sound: [heard(0, 130_000, 0)], lengthMs: 130_000 }
  await engine.film({ ...whole, stretches: [stretch], subtitles: null, frames: 1_300, frameRate: 10, lines: [] })

  const { beeps } = await marksOf(tools.ffmpeg, film.video, 10)
  expect(beeps).toHaveLength(130)
  for (const [second, at] of beeps.entries()) expect(Math.abs(at - second), `the beep in second ${second}`).toBeLessThan(0.02)
  const { stderr } = await run({ file: tools.ffmpeg, args: ["-hide_banner", "-nostats", "-i", film.video, "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], env: process.env, cwd: folder }, new AbortController().signal)
  const [, lufs, peakDb] = /I:\s+(\S+) LUFS[^]*Peak:\s+(\S+) dBFS/.exec(stderr) ?? []
  expect(Math.abs(Number(lufs) + 14), `${lufs} LUFS`).toBeLessThanOrEqual(1)
  expect(Number(peakDb)).toBeLessThanOrEqual(-1)
  // Where two parts meet, after 60.8 and 121.6 seconds, the tone goes on as evenly as elsewhere.
  await ffmpegDoes(tools, folder, "-i", film.video, "-map", "0:a:0", "-ac", "1", "-f", "f32le", "heard")
  const values = new Float32Array(Uint8Array.from(await readFile(join(folder, "heard"))).buffer)
  const sharpestAt = (second: number) => values.subarray(second * 48_000 - 1_024, second * 48_000 + 1_024).reduce((most, value, at, near) => at < 2 ? most : Math.max(most, Math.abs(value - 2 * (near[at - 1] ?? 0) + (near[at - 2] ?? 0))), 0)
  for (const join of [60.8, 121.6]) expect(sharpestAt(join), `the join after ${join} s`).toBeLessThan(1.5 * sharpestAt(join - 0.2))

  // The same beginning of the names, so what is kept of the film before is there. Four tenths of a second are cut in its second part.
  const before = await engine.sound(`${film.video}.sound`, whole)
  const after = await engine.sound(join(folder, "cut"), { ...whole, sound: [heard(0, 70_000, 0), heard(70_400, 130_000, 70_000)], lengthMs: 129_600 })
  expect(after.map(({ sha256 }, index) => sha256 === before[index]?.sha256)).toEqual([true, false, false])
})

test("a part with one other byte, or none at all, is told before anything of it is in the file, and waited for anew", async ({ engine, tools, folder }) => {
  const [chip, x264] = await threeKinds(engine, tools, folder)
  if (!chip || !x264) throw new Error("A stretch is missing")
  const damaged = join(folder, "damaged.h264")
  const bytes = await readFile(chip.file)
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1
  await writeFile(damaged, bytes)
  const video = join(folder, "film.mp4")
  const damages: string[] = []
  const film = { sound: [], loudness: undefined, lengthMs: 6_000, video, subtitles: null, frames: 180, frameRate: 30, lines: [] }
  await engine.film({ ...film, stretches: [x264, { ...chip, file: damaged }, { ...x264, file: join(folder, "nowhere.h264") }] }, (news, say) => {
    if (news.kind !== "Damaged") return
    damages.push(`${news.what} ${news.index}`)
    const again = news.index === 1 ? chip : x264
    say({ kind: "There", what: news.what, index: news.index, file: again.file, sha256: again.sha256 })
  })
  expect(damages).toEqual(["Picture 1", "Picture 2"])
  const [one, other] = await Promise.all([chip, x264].map(({ file }) => looksOf(tools, folder, file)))
  expect(await looksOf(tools, folder, video)).toEqual([...other ?? [], ...one ?? [], ...other ?? []])
})

test("a part of the sound that is stopped once it was written leaves no file", async ({ tools, folder }) => {
  const [file, stop] = [join(folder, "part.aac.part"), new AbortController()]
  const written = writeSoundPart({ sounds: [], lengthMs: 60_800, loudness: { liftDb: 0, turnedDownDb: 0 }, file }, tools, stop.signal)
  // Its peak is measured now.
  await expect.poll(() => access(file).then(() => true, () => false), { intervals: [5] }).toBe(true)
  stop.abort(new Error("cancelled"))
  await expect(written).rejects.toThrow()
  expect(await readdir(folder)).toEqual([])
})

test("a stretch whose brightness goes from 0 to 255, or that begins in the middle, is refused", async ({ engine, tools, folder }) => {
  const taken = async (name: string) => engine.stretch({ file: join(folder, "taken"), pictures: PICTURES, frames: 60, comesAs: { kind: "Encoded" } }, [await readFile(join(folder, name))])
  await copyFile(CHIP, join(folder, "chip.h264"))
  await ffmpegDoes(tools, folder, "-i", "chip.h264", "-c", "copy", "-bsf:v", "h264_metadata=video_full_range_flag=1", "full.h264")
  await expect(taken("full.h264")).rejects.toThrow("from 0 to 255")
  await ffmpegDoes(tools, folder, "-i", "chip.h264", "-c", "copy", "-bsf:v", "noise=drop='lt(n,1)'", "late.h264")
  await expect(taken("late.h264")).rejects.toThrow("begin with a whole picture")
})
