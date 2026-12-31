import { createHash, randomBytes } from "node:crypto"
import { access, copyFile, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { run } from "@workbench/programs"
import type { JobInput } from "@workbench/video-engine"

import { CAN_BEGIN, CAN_END, readPictureIndex } from "../../packages/video-engine/src/picture-index.ts"
import { writeSoundPart } from "../../packages/video-engine/src/sound-part.ts"
import type { Tools } from "../../packages/video-engine/src/tools.ts"
import { expect, test, type CopiedStretch, type DrawnStretch, type Engine } from "./engine.ts"
import { marksOf } from "./flash-and-beep.ts"
import type { RecordingName } from "./make-recordings.ts"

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
  // The one with the lowest profile first. Two of the same chip after each other, the ends that a run of a recording leaves out, and a mix that no order of encoders repeats.
  const stretches = [phone, chip, x264, { ...chip, uses: 57 }, phone, x264, { ...phone, uses: 58 }, chip, { ...x264, uses: 59 }]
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
  // The head says what a player must be able to do for all of it, which is the chip's High and not the phone's Baseline.
  const head = await readFile(video)
  expect(head[head.indexOf("avcC") + "avcC".length + 1]).toBe(100)
})

test("the sound of a longer film is made in parts that nobody hears, stays beside the picture, is as loud as it should be, and is the same before a cut", async ({ engine, tools, folder }) => {
  const path = join(folder, "tone.mkv")
  await ffmpegDoes(tools, folder, "-f", "lavfi", "-i", TONE_AND_BEEPS, "-c:a", "flac", path)
  const heard = (startMs: number, endMs: number, atMs: number) => ({ path, kind: "Recording" as const, track: 0, startMs, endMs, atMs, lines: [] })
  // What the page reckoned is far off, on purpose.
  const film = { loudness: { liftDb: -6, lufs: -14, peakDb: -1 }, video: join(folder, "film.mp4") }
  const pictures = { width: 160, height: 90, frameRate: 10 }
  // Noise, so that the file is written in several goes.
  const stretch = await engine.stretch({ file: join(folder, "0.h264"), pictures, frames: 1_300, comesAs: { kind: "Pictures", bitsPerSecond: 1_000_000 } }, Array.from({ length: 1_300 }, () => randomBytes(160 * 90 * 1.5)))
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

  // The file is begun with a part of another sound, before anybody knows that all of it has to be made anew.
  const [anew, wrong] = [join(folder, "anew.mp4"), after[1]]
  if (!wrong) throw new Error("The other sound has no second part")
  const there = (part: typeof wrong, index: number) => ({ kind: "There" as const, what: "Sound" as const, index, file: part.file, sha256: part.sha256 })
  let isTold = false
  await engine.do("film", { pictures: [{ frames: 1_300, uses: 1_300 }], sounds: before.length, video: anew, subtitles: null, frames: 1_300, frameRate: 10, lines: [] }, (news, say) => {
    if (news.kind !== "Wrote" || isTold) return
    isTold = true
    say({ kind: "SoundAnew" })
    for (const [index, part] of before.entries()) say(there(part, index))
  }, undefined, [{ kind: "There", what: "Picture", index: 0, file: stretch.file, sha256: stretch.sha256 }, there(wrong, 0)])
  expect(isTold).toBe(true)
  const digestOf = (file: string) => ffmpegDoes(tools, folder, "-i", file, "-map", "0:a:0", "-c", "copy", "-f", "md5", "-")
  expect(await digestOf(anew)).toBe(await digestOf(film.video))
})

test("a part with one other byte, or none at all, is told before anything of it is in the file, and waited for anew, and so is a sound that comes late", async ({ engine, tools, folder }) => {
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

  // Its first pictures are read before any of the sound is there, and the file is the same.
  const late = join(folder, "late.mp4")
  const [silence] = await engine.sound(`${video}.sound`, film)
  if (!silence) throw new Error("The film has no sound")
  const there = (what: "Picture" | "Sound", index: number, { file, sha256 }: Pick<typeof silence, "file" | "sha256">) => ({ kind: "There" as const, what, index, file, sha256 })
  const pictures = [x264, chip, x264].map(({ frames }) => ({ frames, uses: frames }))
  await engine.do("film", { pictures, sounds: 1, video: late, subtitles: null, frames: 180, frameRate: 30, lines: [] }, (news, say) => {
    if (news.kind !== "Damaged") return
    say(there("Picture", 1, chip))
    say(there("Sound", 0, silence))
  }, undefined, [there("Picture", 0, x264), there("Picture", 1, { ...chip, file: damaged }), there("Picture", 2, x264)])
  expect((await readFile(late)).equals(await readFile(video))).toBe(true)

  // A sound that is damaged too, and made anew as a whole before the right one comes, is waited for all the same.
  let isAnew = false
  await engine.do("film", { pictures, sounds: 1, video: late, subtitles: null, frames: 180, frameRate: 30, lines: [] }, (news, say) => {
    if (news.kind !== "Damaged") return
    isAnew = true
    // As from another process: by then the file waits for it.
    setImmediate(() => {
      say({ kind: "SoundAnew" })
      say(there("Sound", 0, silence))
    })
  }, undefined, [there("Picture", 0, x264), there("Picture", 1, chip), there("Picture", 2, x264), there("Sound", 0, { ...silence, sha256: chip.sha256 })])
  expect(isAnew).toBe(true)
  expect((await readFile(late)).equals(await readFile(video))).toBe(true)
})

test("the whole sound of a long film may come once all of its pictures were read", async ({ engine, tools, folder }) => {
  const pictures = { width: 160, height: 90, frameRate: 10 }
  const stretch = await engine.stretch({ file: join(folder, "0.h264"), pictures, frames: 64, comesAs: { kind: "Pictures", bitsPerSecond: 100_000 } }, Array.from({ length: 64 }, () => new Uint8Array(160 * 90 * 1.5)))
  // 12 minutes: 34,200 pieces of sound, and four times as many buffers.
  const [parts, stretches] = [12, 114]
  const [silence] = await engine.sound(join(folder, "silence"), { sound: [], loudness: undefined, lengthMs: 60_800 })
  if (!silence) throw new Error("The film has no sound")
  const picture = (index: number, sha256 = stretch.sha256) => ({ kind: "There" as const, what: "Picture" as const, index, file: stretch.file, sha256 })
  const video = join(folder, "film.mp4")
  await engine.do("film", { pictures: Array.from({ length: stretches }, () => ({ frames: 64, uses: 64 })), sounds: parts, video, subtitles: null, frames: stretches * 64, frameRate: 10, lines: [] }, (news, say) => {
    // It has come to the last one.
    if (news.kind !== "Damaged") return
    for (let index = 0; index < parts; index += 1) say({ kind: "There", what: "Sound", index, file: silence.file, sha256: silence.sha256 })
    say(picture(news.index))
  }, undefined, Array.from({ length: stretches }, (_, index) => picture(index, index === stretches - 1 ? silence.sha256 : undefined)))
  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=nb_frames", video], env: process.env, cwd: folder }, new AbortController().signal)
  expect(stdout.trim().split(/\r?\n/).map(Number)).toEqual([stretches * 64, parts * 2_850 + 1])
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

test("a stretch whose brightness goes from 0 to 255, that begins in the middle, or whose pictures wait for later ones, is refused", async ({ engine, tools, folder }) => {
  const taken = async (name: string) => engine.stretch({ file: join(folder, "taken"), pictures: PICTURES, frames: 60, comesAs: { kind: "Encoded" } }, [await readFile(join(folder, name))])
  await copyFile(CHIP, join(folder, "chip.h264"))
  await ffmpegDoes(tools, folder, "-i", "chip.h264", "-c", "copy", "-bsf:v", "h264_metadata=video_full_range_flag=1", "full.h264")
  await expect(taken("full.h264")).rejects.toThrow("from 0 to 255")
  await ffmpegDoes(tools, folder, "-i", "chip.h264", "-c", "copy", "-bsf:v", "noise=drop='lt(n,1)'", "late.h264")
  await expect(taken("late.h264")).rejects.toThrow("begin with a whole picture")
  await ffmpegDoes(tools, folder, ...clock(2), "-c:v", "libx264", "-bf", "2", "ahead.h264")
  await expect(taken("ahead.h264")).rejects.toThrow("waits for a later one")
})

const HD = { width: 1280, height: 720, frameRate: 30 }

/** Has the engine look through a recording. Nothing when no film can copy from it. */
async function indexOf(engine: Engine, folder: string, path: string, name: string) {
  const [index, sets] = [join(folder, `${name}.pictures`), join(folder, `${name}.sets`)]
  if (!await engine.do("pictures", { path, file: index, sets })) return undefined
  const { timesMs, marks } = await readPictureIndex(index)
  const last = (from: number, until: number, bit: number) => marks.subarray(from, until).findLastIndex(mark => (mark & bit) !== 0) + from
  return {
    timesMs,
    /** What can be copied of so many pictures: from the first one on that can begin it, up to the last one that can end it. */
    run: (from: number, until: number): CopiedStretch => {
      const first = marks.findIndex((mark, place) => place >= from && (mark & CAN_BEGIN) !== 0)
      return { frames: last(first, until, CAN_END) + 1 - first, copied: { path, index, sets, fromPicture: first } }
    },
  }
}

test("a recording can be copied from exactly when its pictures fit beside those of other encoders", async ({ engine, folder, recordings }) => {
  const canBe = async (...names: RecordingName[]) => Promise.all(names.map(async name => await indexOf(engine, folder, recordings[name], name) !== undefined))
  expect(await canBe("two-sounds.mkv", "sixty-pictures.mp4", "changing-rate.mp4", "cut-off.mkv", "whole-every-10-s.mkv", "open-groups.mp4", "phone.mp4", "looks-far-ahead.mp4", "begins-late.mkv")).toEqual(Array.from({ length: 9 }, () => true))
  expect(await canBe("hevc.mov", "vp9.webm", "av1.mp4", "hdr.mov", "turned.mov", "full-range.mp4", "changed-midway.mkv")).toEqual(Array.from({ length: 7 }, () => false))
})

test("copied pictures are the recordings' own, whatever stands beside them, and the check finds what is wrong in a file and nothing in a right one", async ({ engine, tools, folder, recordings }) => {
  const names = ["whole-every-10-s.mkv", "open-groups.mp4", "phone.mp4", "looks-far-ahead.mp4", "begins-late.mkv"] as const
  const [every10, open, phone, ahead, late] = await Promise.all(names.map(name => indexOf(engine, folder, recordings[name], name)))
  if (!every10 || !open || !phone || !ahead || !late) throw new Error("A recording can't be copied from")
  await ffmpegDoes(tools, folder, "-i", recordings["phone.mp4"], "-map", "0:v:0", "-frames:v", "40", "-pix_fmt", "nv12", "-f", "rawvideo", "whole")
  const whole = await readFile(join(folder, "whole"))
  const size = HD.width * HD.height * 1.5
  const drawn = await engine.stretch({ file: join(folder, "drawn.h264"), pictures: HD, frames: 40, comesAs: { kind: "Pictures", bitsPerSecond: 8_000_000 } }, Array.from({ length: 40 }, (_, at) => whole.subarray(at * size, (at + 1) * size)))

  const long = every10.run(290, 600)
  const inTwo = [{ ...long, frames: 100 }, { frames: long.frames - 100, copied: { ...long.copied, fromPicture: long.copied.fromPicture + 100 } }]
  // Two stretches of one run, which part in the middle of a group, a recording that is gone on with, one that is gone back in, and new pictures on both sides.
  const stretches: (DrawnStretch | CopiedStretch)[] = [ahead.run(60, 130), { ...drawn, uses: 38 }, ...inTwo, phone.run(60, 90), phone.run(150, 200), open.run(0, 170), every10.run(0, 45), drawn, late.run(120, 200), ahead.run(240, 300)]
  const usesOf = (stretch: DrawnStretch | CopiedStretch) => "copied" in stretch ? stretch.frames : stretch.uses ?? stretch.frames
  const frames = stretches.reduce((sum, stretch) => sum + usesOf(stretch), 0)
  const beeps = join(folder, "beeps.mkv")
  await ffmpegDoes(tools, folder, ...BEEPS, "-c:a", "flac", beeps)
  const [video, lengthMs] = [join(folder, "film.mp4"), frames / 30 * 1000]
  const film = { sound: [{ path: beeps, kind: "Recording" as const, track: 0, startMs: 0, endMs: Math.round(lengthMs), atMs: 0 }], loudness: undefined, lengthMs, video, subtitles: null, frames, frameRate: 30, lines: [] }
  await engine.film({ ...film, stretches })

  const files = [...new Set(stretches.map(stretch => "copied" in stretch ? stretch.copied.path : stretch.file))]
  const looks = new Map(await Promise.all(files.map(async file => [file, await looksOf(tools, folder, file)] as const)))
  const meant = stretches.flatMap(stretch => {
    const from = "copied" in stretch ? stretch.copied.fromPicture : 0
    return looks.get("copied" in stretch ? stretch.copied.path : stretch.file)?.slice(from, from + usesOf(stretch)) ?? []
  })
  expect(meant).toHaveLength(frames)
  expect(await looksOf(tools, folder, video)).toEqual(meant)
  // Nothing before the first picture, though some are decoded two pictures ahead.
  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=start_time,nb_frames", "-select_streams", "v:0", video], env: process.env, cwd: folder }, new AbortController().signal)
  expect(stdout.trim()).toBe(`0.000000,${frames}`)
  const { beeps: heard } = await marksOf(tools.ffmpeg, video, 30)
  for (const [second, at] of heard.entries()) expect(Math.abs(at - second), `the beep in second ${second}`).toBeLessThan(0.02)

  const [soundPart] = await engine.sound(`${video}.sound`, film)
  if (!soundPart) throw new Error("The film has no sound")
  let picture = 0
  const places = stretches.flatMap((stretch): JobInput<"check">["places"] => {
    const place = { picture, count: usesOf(stretch), sound: { file: soundPart.file, startsMs: 0 } }
    picture += place.count
    return [{ ...place, from: "copied" in stretch ? { kind: "Recording", ...stretch.copied } : { kind: "Stretch", file: stretch.file } }]
  })
  const check = (changes: Partial<JobInput<"check">> = {}) => engine.do("check", { video, frames, frameRate: 30, places, ...changes })
  expect(await check()).toEqual({ isRight: true })
  expect(await check({ frames: frames - 1 })).toEqual({ isRight: false, places: [] })
  const [first, second, ...others] = places
  if (!first?.sound || !second) throw new Error("The film has no places")
  // A picture that isn't the one that was meant, and sound that stands 40 ms too late.
  expect(await check({ places: [first, { ...second, picture: second.picture + 1 }, { ...first, sound: { ...first.sound, startsMs: 40 } }, ...others] })).toEqual({ isRight: false, places: [1, 2] })
  // Bytes in the middle of the first copied picture behind the drawn ones.
  const { stdout: at } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "packet=pos,size,pts_time", "-select_streams", "v:0", video], env: process.env, cwd: folder }, new AbortController().signal)
  const [, bytes, from] = (at.trim().split(/\r?\n/)[(places[2]?.picture ?? 0)] ?? "").split(",").map(Number)
  const damaged = await readFile(video)
  damaged.fill(0x55, (from ?? 0) + (bytes ?? 0) / 2, (from ?? 0) + (bytes ?? 0) / 2 + 200)
  await writeFile(video, damaged)
  expect(await check()).toMatchObject({ isRight: false, places: expect.arrayContaining([2]) as unknown })
})

test("a run that its recording doesn't give is told for each of its stretches, and drawn", async ({ engine, tools, folder, recordings }) => {
  const [phone, other] = [await indexOf(engine, folder, recordings["phone.mp4"], "phone"), await indexOf(engine, folder, recordings["open-groups.mp4"], "open")]
  if (!phone || !other) throw new Error("A recording can't be copied from")
  await ffmpegDoes(tools, folder, "-i", recordings["phone.mp4"], "-map", "0:v:0", "-c", "copy", "-frames:v", "30", "-f", "h264", "drawn.h264")
  const drawn = await readFile(join(folder, "drawn.h264"))
  const stretch = await engine.stretch({ file: join(folder, "0.h264"), pictures: HD, frames: 30, comesAs: { kind: "Encoded" } }, [drawn])
  // The file was cut off since it was looked through: its beginning is as it was.
  const short = join(folder, "short.mp4")
  await ffmpegDoes(tools, folder, "-i", recordings["phone.mp4"], "-c", "copy", "-t", "5", short)
  const { copied } = phone.run(120, 180)
  const gone = { frames: 30, copied: { ...copied, path: short } }
  const damages: number[] = []
  const reasons = new Set<string>()
  const film = { sound: [], loudness: undefined, video: join(folder, "film.mp4"), subtitles: null, frameRate: 30, lines: [] }
  await engine.film({ ...film, lengthMs: 4_000, frames: 120, stretches: [stretch, gone, { ...gone, copied: { ...gone.copied, fromPicture: copied.fromPicture + 30 } }, stretch] }, (news, say) => {
    if (news.kind !== "Damaged") return
    damages.push(news.index)
    reasons.add(news.why)
    say({ kind: "There", what: news.what, index: news.index, file: stretch.file, sha256: stretch.sha256 })
  })
  expect(damages).toEqual([1, 2])
  expect([...reasons]).toEqual(["A recording ends before all of its pictures 120 to 179 came"])
  const looks = await looksOf(tools, folder, stretch.file)
  expect(await looksOf(tools, folder, film.video)).toEqual([...looks, ...looks, ...looks, ...looks])
})
