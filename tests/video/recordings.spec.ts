import { copyFile, readFile, stat, truncate, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { HeardPart } from "@workbench/contracts"
import { fileDigest, run } from "@workbench/programs"
import type { RecordingFacts } from "@workbench/video-engine"

import { expect, test, type DrawnStretch } from "./engine.ts"
import { marksOf } from "./flash-and-beep.ts"
import type { RecordingName } from "./make-recordings.ts"

const ONE_SOUND = [{ index: 0, name: null }]
const USUAL: Partial<RecordingFacts> = { width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: ONE_SOUND }

/** What each made recording is, where it differs from most. */
const FACTS: Readonly<Partial<Record<RecordingName, Partial<RecordingFacts>>>> = {
  "two-sounds.mkv": { soundTracks: [{ index: 0, name: "Microphone" }, { index: 1, name: "Computer sound" }] },
  "sixty-pictures.mp4": { frameRate: 60 },
  "four-k.mp4": { width: 3840, height: 2160, frameRate: 60 },
  "hevc.mov": { frameRate: 29.97 },
  "vp9.webm": { frameRate: 25 },
  "av1.mp4": {},
  // Watched upright, although it lies on its side in the file.
  "turned.mov": { width: 1080, height: 1920, rotation: 90 },
  // 420 pictures in 11.85 seconds.
  "changing-rate.mp4": { frameRate: 35.443 },
  "hdr.mov": { isHdr: true },
  "without-sound.mp4": { soundTracks: [] },
  "cut-off.mkv": { isCutOff: true },
}
const LENGTHS_MS: Readonly<Partial<Record<RecordingName, number>>> = { "sixty-pictures.mp4": 70_000, "cut-off.mkv": 7_200 }
const USUAL_LENGTH_MS = 12_000

test("every kind of recording is read as what it is, and stays as it was", async ({ recordings, engine, folder }) => {
  for (const [name, own] of Object.entries(FACTS) as [RecordingName, Partial<RecordingFacts>][]) {
    const path = recordings[name]
    const [digest, { mtimeMs, size }] = [await fileDigest(path), await stat(path)]
    const facts = await engine.do("read", { path })
    expect({ name, ...facts }).toMatchObject({ name, ...USUAL, ...own, sizeBytes: size })
    expect(Math.abs(facts.lengthMs - (LENGTHS_MS[name] ?? USUAL_LENGTH_MS)), `the length of ${name}`).toBeLessThanOrEqual(40)
    // A picture at the beginning, and one after the last picture has begun.
    for (const atMs of [0, facts.lengthMs]) {
      const file = join(folder, `${name}-${atMs}.jpg`)
      await engine.do("still", { path, atMs, isHdr: facts.isHdr, file })
      expect([...(await readFile(file)).subarray(0, 2)], `${name} at ${atMs}`).toEqual([0xff, 0xd8])
    }
    expect({ name, digest: await fileDigest(path), changed: (await stat(path)).mtimeMs }).toEqual({ name, digest, changed: mtimeMs })
  }
})

test("a file without a picture or that can't be read is refused with the reason", async ({ recordings, engine, folder }) => {
  await expect(engine.do("read", { path: recordings["sound-only.mp4"] })).rejects.toThrow("NoPicture")
  await expect(engine.do("read", { path: recordings["damaged.mp4"] })).rejects.toThrow("CantBeRead")
  // A list of other files, which ffmpeg would follow.
  const list = join(folder, "list.mp4")
  await writeFile(list, `#EXTM3U\n#EXTINF:12,\n${recordings["av1.mp4"]}\n#EXT-X-ENDLIST\n`)
  await expect(engine.do("read", { path: list })).rejects.toThrow("CantBeRead")
})

test("a recording whose length was never written is cut off only when it stops inside something", async ({ recordings, tools, engine, folder }) => {
  // As a recording program writes it until it is told to stop, and as others send it.
  const sent = join(folder, "sent.mkv")
  const { code, stderr } = await run({ file: tools.ffmpeg, args: ["-v", "error", "-i", recordings["two-sounds.mkv"], "-map", "0", "-c", "copy", "-live", "1", sent], env: process.env, cwd: folder }, new AbortController().signal)
  expect(code, stderr).toBe(0)
  const crashed = join(folder, "crashed.mkv")
  await copyFile(sent, crashed)
  await truncate(crashed, Math.round((await stat(sent)).size / 2))
  const [whole, part] = [await engine.do("read", { path: sent }), await engine.do("read", { path: crashed })]
  expect(whole).toMatchObject({ isCutOff: false })
  expect(whole.lengthMs).toBeGreaterThan(11_900)
  expect(part).toMatchObject({ isCutOff: true })
  expect(part.lengthMs).toBeGreaterThan(4_000)
  expect(part.lengthMs).toBeLessThan(8_000)
  expect(part.fingerprint).not.toBe(whole.fingerprint)
})

test("the loudness of a sound stands at its own time, and of the sound that was asked for", async ({ recordings, engine, folder }) => {
  const levelsOf = async (track: number) => {
    const file = join(folder, `levels-${track}`)
    await engine.do("levels", { path: recordings["two-sounds.mkv"], kind: "Recording", track, file })
    return readFile(file)
  }
  const [beeps, music] = [await levelsOf(0), await levelsOf(1)]
  for (const second of [1, 6, 11]) {
    // A beep of 100 ms at the start of every second, and silence until the next one.
    expect(beeps[second * 100 + 5], `the beep at ${second} s`).toBeGreaterThan(200)
    expect(beeps[second * 100 + 50], `the silence after ${second} s`).toBeLessThan(60)
    expect(music[second * 100 + 50], `the music at ${second} s`).toBeGreaterThan(150)
  }
  expect(Math.abs(beeps.length - 1_200)).toBeLessThanOrEqual(4)
})

test("a copy is upright and in normal colours, in parts that keep every picture's own time", async ({ recordings, tools, engine, folder }) => {
  const read = async (args: readonly string[]) => {
    const { code, stdout, stderr } = await run({ file: tools.ffprobe, args: ["-v", "error", "-select_streams", "v:0", "-of", "csv=p=0", ...args], env: process.env, cwd: folder }, new AbortController().signal)
    expect(code, stderr).toBe(0)
    return stdout.trim().split(/\s+/)
  }
  const copyOf = async (name: RecordingName, kind: "Play" | "Full", fromPart = 0) => {
    const parts = join(folder, `${name}-${kind}`)
    const told: number[] = []
    await engine.do("copy", { path: recordings[name], kind, isHdr: name === "hdr.mov", folder: parts, fromPart, untilPart: 3, givesWay: true }, part => told.push(part))
    expect(told).toEqual([0, 1, 2].slice(fromPart))
    return told.map(part => join(parts, `${part}.mkv`))
  }
  const looksOf = async (path: string) => (await read(["-show_entries", "stream=codec_name,width,height,color_space,color_transfer,color_primaries:stream_side_data=rotation", path])).join()
  const beginnings = async (path: string) => (await read(["-show_entries", "packet=pts_time", path])).map(time => Math.round(Number(time.replace(",", "")) * 1000)).toSorted((one, other) => one - other)

  const [, turned = ""] = await copyOf("turned.mov", "Play")
  expect(await looksOf(turned)).toBe("h264,606,1080,bt709,bt709,bt709")
  const [whole = "", last = ""] = await copyOf("turned.mov", "Full", 1)
  expect(await looksOf(whole)).toBe("h264,1080,1920,bt709,bt709,bt709")
  expect([(await beginnings(whole))[0], (await beginnings(last))[0]]).toEqual([4_000, 8_000])

  const changing = await copyOf("changing-rate.mp4", "Play")
  const times = await Promise.all(changing.map(beginnings))
  const originals = await beginnings(recordings["changing-rate.mp4"])
  expect(times.flat()).toHaveLength(originals.length)
  expect(times.flat().every((time, index) => Math.abs(time - (originals[index] ?? 0)) <= 1)).toBe(true)
  expect(times.map(([first]) => first)).toEqual([0, 4_000, 8_000])

  // The square in the corner is white for the first tenth of a second, and black then.
  const [, normal = ""] = await copyOf("hdr.mov", "Play")
  expect(await looksOf(normal)).toBe("h264,1920,1080,bt709,bt709,bt709")
  const brightness = async (atS: number) => {
    const file = join(folder, `corner-${atS}`)
    const args = ["-v", "error", "-copyts", "-i", normal, "-vf", `select='gte(t,${atS})',crop=8:8:iw-40:ih-40,format=gray`, "-frames:v", "1", "-f", "rawvideo", file]
    expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
    return (await readFile(file))[0]
  }
  expect(await brightness(4)).toBeGreaterThan(170)
  expect(await brightness(4.5)).toBeLessThan(30)
})

test("a recording without a voice gives no words, only its pauses", async ({ recordings, engine, folder }) => {
  // Beeps with silence between them, and music without any.
  for (const track of [0, 1]) {
    const [levels, heard] = [join(folder, `levels-${track}`), join(folder, `sound-${track}`)]
    await engine.do("sound", { path: recordings["two-sounds.mkv"], kind: "Recording", track, heard, levels })
    const parts: HeardPart[] = []
    await engine.do("listen", { levels, heard, lengthMs: USUAL_LENGTH_MS, language: "auto", after: -1 }, part => parts.push(part))
    expect(parts).toEqual([expect.objectContaining({ part: 0, fromMs: 0, toMs: USUAL_LENGTH_MS, words: [], isLast: true })])
    if (track === 0) expect(parts[0]?.pauses).toHaveLength(12)
  }
})

/** The parts of a film with the sounds that are heard in each, one after the other. */
const filmOf = (...parts: readonly { readonly path: string, readonly tracks: readonly number[], readonly startMs: number, readonly endMs: number }[]) => {
  let atMs = 0
  return parts.flatMap(({ tracks, ...part }) => {
    const beginsAt = atMs
    atMs += part.endMs - part.startMs
    return tracks.map(track => ({ ...part, kind: "Recording" as const, track, atMs: beginsAt }))
  })
}

test("stretches are joined to one film whose sound stays with its picture to the end, with its subtitles beside it", async ({ recordings, tools, engine, folder }) => {
  const path = recordings["sixty-pictures.mp4"]
  const pictures = { width: 1920, height: 1080, frameRate: 60 }
  // The film goes back in its recording: 11 seconds from 0:30.3, then 14 from 0:02.8. Every cut stands beside a flash.
  const sound = filmOf({ path, tracks: [0], startMs: 30_300, endMs: 41_300 }, { path, tracks: [0], startMs: 2_800, endMs: 16_800 })
  const drawn = [[30.3, 600], [40.3, 60], [2.8, 540], [11.8, 300]] as const
  const [first, second, third, fourth] = await Promise.all(drawn.map(async ([fromS, count], at) => {
    const file = join(folder, `${at}.h264`)
    const args = ["-v", "error", "-ss", String(fromS), "-i", path, "-an", "-frames:v", String(count), "-c:v", "libx264", "-preset", "superfast", "-bf", "0", "-g", "120", file]
    expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
    return readFile(file)
  }))
  if (!first || !second || !third || !fourth) throw new Error("A stretch is missing")
  const stretches: DrawnStretch[] = []
  for (const [piece, frames] of [[first, 600], [Buffer.concat([second, third]), 600], [fourth, 300]] as const) {
    // Pieces end anywhere, as the page sends them.
    stretches.push(await engine.stretch({ file: join(folder, `${stretches.length}.h264`), pictures, frames, comesAs: { kind: "Encoded" } }, [piece.subarray(0, 100_001), piece.subarray(100_001)]))
  }
  await expect(engine.stretch({ file: join(folder, "short"), pictures, frames: 301, comesAs: { kind: "Encoded" } }, [fourth])).rejects.toThrow("300 pictures in place of 301")

  const [video, srt, vtt] = [join(folder, "My video, 50% & more.mp4"), join(folder, "My video.srt"), join(folder, "My video.vtt")]
  const lines = [{ startMs: 700, endMs: 2_050, text: "Hi. <b>One & two</b>" }, { startMs: 3_661_001, endMs: 3_662_000, text: "The second\n\nline" }]
  const written: number[] = []
  await engine.film({ stretches, video, subtitles: { srt, vtt }, lengthMs: 25_000, frames: 1_500, frameRate: 60, sound, lines }, news => { if (news.kind === "Wrote") written.push(news.bytes) })
  expect(written).toEqual(written.toSorted((one, other) => one - other))
  expect(written.at(-1)).toBeGreaterThan(stretches.reduce((sum, { bytes }) => sum + bytes, 0))

  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=codec_name,width,height,r_frame_rate,color_space,sample_rate,channels", video], env: process.env, cwd: folder }, new AbortController().signal)
  expect(stdout.trim().split(/\r?\n/)).toEqual(["h264,1920,1080,bt709,60/1", "aac,48000,2,0/0"])
  const { flashes, beeps, pictures: count } = await marksOf(tools.ffmpeg, video, 60)
  expect(count).toBe(1_500)
  // 0:31 to 0:41 of the recording, then 0:03 to 0:16.
  const expected = [...Array.from({ length: 11 }, (_, second) => 0.7 + second), ...Array.from({ length: 14 }, (_, second) => 11.2 + second)]
  expect(flashes.map(at => Math.round(at * 60))).toEqual(expected.map(at => Math.round(at * 60)))
  expect(beeps).toHaveLength(expected.length)
  for (const [index, at] of flashes.entries()) expect(Math.abs((beeps[index] ?? 0) - at), `flash ${index}`).toBeLessThan(0.04)

  expect(await readFile(srt, "utf8")).toBe("1\n00:00:00,700 --> 00:00:02,050\nHi. <b>One & two</b>\n\n2\n01:01:01,001 --> 01:01:02,000\nThe second line\n")
  expect(await readFile(vtt, "utf8")).toBe("WEBVTT\n\n00:00:00.700 --> 00:00:02.050\nHi. &lt;b&gt;One &amp; two&lt;/b&gt;\n\n01:01:01.001 --> 01:01:02.000\nThe second line\n")
})

test("whole pictures are encoded without a video chip, and a sound that was left out or is missing leaves silence", async ({ recordings, tools, engine, folder }) => {
  const pictures = { width: 640, height: 360, frameRate: 29.97 }
  const grey = (count: number) => Array.from({ length: count }, (_, picture) => new Uint8Array(640 * 360 * 1.5).fill(100 + picture))
  const comesAs = { kind: "Pictures", bitsPerSecond: 4_000_000 } as const
  const [file, frames] = [join(folder, "0.h264"), 90]
  await expect(engine.stretch({ file, pictures, frames, comesAs }, [new Uint8Array(10)])).rejects.toThrow("A piece of a stretch has 10 bytes")
  const stretch = await engine.stretch({ file, pictures, frames, comesAs }, grey(frames))

  const video = join(folder, "film.mp4")
  // The music alone, then a recording without any sound, then the microphone's beeps with the music.
  const [two, silent] = [recordings["two-sounds.mkv"], recordings["without-sound.mp4"]]
  const sound = filmOf({ path: two, tracks: [1], startMs: 0, endMs: 1_000 }, { path: silent, tracks: [], startMs: 0, endMs: 1_000 }, { path: two, tracks: [0, 1], startMs: 4_000, endMs: 5_003 })
  await engine.film({ stretches: [stretch], video, subtitles: null, lengthMs: 3_003, frames, frameRate: pictures.frameRate, sound, lines: [] })
  const levels = join(folder, "levels")
  await engine.do("levels", { path: video, kind: "Recording", track: 0, file: levels })
  const heard = await readFile(levels)
  const loudest = (fromMs: number, toMs: number) => Math.max(...heard.subarray(fromMs / 10, toMs / 10))
  const [music, silence, both, musicAgain] = [loudest(50, 950), loudest(1_100, 1_900), loudest(2_020, 2_080), loudest(2_300, 2_900)]
  expect(Math.abs(music - musicAgain)).toBeLessThanOrEqual(3)
  expect(silence).toBeLessThan(40)
  expect(both).toBeGreaterThan(music + 10)
  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=codec_name,r_frame_rate,nb_frames,duration", video], env: process.env, cwd: folder }, new AbortController().signal)
  expect(stdout.trim().split(/\r?\n/)[0]).toBe("h264,30000/1001,3.003000,90")
})
