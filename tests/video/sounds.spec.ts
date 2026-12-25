import { copyFile, readdir, readFile, stat, truncate, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { run } from "@workbench/programs"
import type { JobInput } from "@workbench/video-engine"
import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import type { Tools } from "../../packages/video-engine/src/tools.ts"
import { expect, test, type Engine } from "./engine.ts"
import { CAMERA } from "./make-recordings.ts"

const SONGS = ["song.mp3", "song.wav", "song.m4a", "song-lossless.m4a", "song.ogg", "song.flac"] as const
const SONG_MS = 60_000
/** What a packet at the end adds in some of the kinds. */
const SAME_LENGTH_MS = 30
const KEPT_SHARE = 0.6
/** How long the camera pair shows each of its pictures. */
const PICTURE_MS = 1000 / 30
/** What a recording program dropped of its sound: 60 ms, after ten seconds. */
const DROPPED_LEVELS = 6
const WITH_A_GAP = `asetpts='if(gte(T,10),PTS+${DROPPED_LEVELS / 100}/TB,PTS)'`
/** A louder fan that swells once a second, and goes on alone for a while after the last word. */
const ALONE_S = 3
const WITH_AN_UNEVEN_FAN = `[0:a:0]apad=pad_dur=${ALONE_S}[voice];anoisesrc=color=pink:seed=5:amplitude=0.05:sample_rate=48000,tremolo=f=1:d=0.7[fan];[voice][fan]amix=normalize=0:duration=first`
/** A sound with one channel is heard on both sides. */
const ON_BOTH_SIDES = "pan=stereo|c0=c0|c1=c0"

/** What ffmpeg itself measures of a sound. */
async function measured(ffmpeg: string, path: string, track = 0, ...first: readonly string[]): Promise<{ readonly lufs: number, readonly peakDb: number }> {
  const args = ["-hide_banner", "-nostats", "-i", path, "-map", `0:a:${track}`, "-af", [...first, "ebur128=peak=true:framelog=quiet"].join(","), "-f", "null", "-"]
  const { stderr } = await run({ file: ffmpeg, args, env: process.env, cwd: "." }, new AbortController().signal)
  const [, lufs, peakDb] = /I:\s+(\S+) LUFS[^]*Peak:\s+(\S+) dBFS/.exec(stderr) ?? []
  return { lufs: Number(lufs), peakDb: peakDb === "-inf" ? -Infinity : Number(peakDb) }
}

/** Runs ffmpeg with files of its own. */
async function ffmpegDoes({ ffmpeg }: Tools, folder: string, ...args: readonly string[]): Promise<void> {
  expect((await run({ file: ffmpeg, args: ["-v", "error", "-y", ...args], env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
}

/** Makes a film of ten seconds and one grey picture, and answers the place of its file. */
async function film(engine: Engine, folder: string, name: string, heard: Pick<JobInput<"finish">, "sound" | "loudness">): Promise<string> {
  const [stretch, video] = [join(folder, `${name}-0.mp4`), join(folder, `${name}.mp4`)]
  await engine.stretch({ file: stretch, pictures: { width: 160, height: 90, frameRate: 10 }, comesAs: { kind: "Pictures", bitsPerSecond: 100_000 } }, Array.from({ length: 100 }, () => new Uint8Array(160 * 90 * 1.5).fill(128)))
  const shares: number[] = []
  await engine.do("finish", { stretches: [stretch], video, subtitles: null, lengthMs: 10_000, frames: 100, lines: [], ...heard }, share => shares.push(share))
  expect(shares).toEqual(shares.toSorted((one, other) => one - other))
  return video
}

test("music of every kind is read as long as it is heard, also when a file claims more than it holds", async ({ filmFiles, engine, folder }) => {
  for (const name of SONGS) {
    const path = filmFiles[name]
    const facts = await engine.do("readSound", { path })
    expect({ name, ...facts }).toMatchObject({ name, fingerprint: await fingerprintOf(path), sizeBytes: (await stat(path)).size, soundTracks: [{ index: 0, name: null }] })
    expect(Math.abs(facts.lengthMs - SONG_MS), `the length of ${name}`).toBeLessThanOrEqual(SAME_LENGTH_MS)
  }
  const cutOff = join(folder, "cut-off.mp3")
  await copyFile(filmFiles["song.mp3"], cutOff)
  await truncate(cutOff, Math.round((await stat(cutOff)).size * KEPT_SHARE))
  expect((await engine.do("readSound", { path: cutOff })).lengthMs).toBeLessThan(SONG_MS * 0.7)
})

test("a picture is read whole or refused, whatever its name looks like", async ({ filmFiles, engine, folder }) => {
  // ffmpeg would look for a row of pictures under such a name.
  const patterned = join(folder, "50%d {1}.jpg")
  await copyFile(filmFiles["turned.jpg"], patterned)
  // Browsers save what they show under the ending that the address had.
  const misnamed = join(folder, "logo.jpg")
  await copyFile(filmFiles["picture.webp"], misnamed)
  // Some programs write more behind the end of a PNG.
  const longer = join(folder, "longer.png")
  await writeFile(longer, Buffer.concat([await readFile(filmFiles["see-through.png"]), Buffer.from("written behind the picture's end")]))
  for (const path of [filmFiles["see-through.png"], filmFiles["large.jpg"], filmFiles["turned.jpg"], filmFiles["picture.webp"], patterned, misnamed, longer]) {
    expect(await engine.do("readPicture", { path })).toEqual({ fingerprint: await fingerprintOf(path), sizeBytes: (await stat(path)).size })
  }
  const list = join(folder, "list.png")
  await writeFile(list, `#EXTM3U\n#EXTINF:12,\n${filmFiles["song.mp3"]}\n#EXT-X-ENDLIST\n`)
  const sound = join(folder, "song.png")
  await writeFile(sound, await readFile(filmFiles["song.wav"]))
  for (const path of [filmFiles["cut-off.png"], filmFiles["cut-off.jpg"], filmFiles["cut-off.webp"], list, sound]) {
    await expect(engine.do("readPicture", { path }), path).rejects.toThrow("CantBeRead")
  }
  // Neither does a list or a picture pass for a song.
  for (const path of [list, filmFiles["large.jpg"]]) await expect(engine.do("readSound", { path }), path).rejects.toThrow("CantBeRead")
})

test("a camera's file shows the same picture as a recording of half an hour at its start, in its middle and at its end", async ({ cameraPair, engine }) => {
  const found = await engine.do("lineUp", { recording: { path: cameraPair["long-screen.mp4"], tracks: [0] }, camera: { path: cameraPair["long-camera.mp4"], track: 0 } })
  if (!found.isLinedUp) throw new Error("Not lined up")
  for (const atS of [10, 930, 1_850]) {
    const [seen, right] = [(atS * 1000 - found.startsLaterMs) * (1 + found.clockPpm / 1_000_000), (atS + CAMERA.startsEarlierS) * 1000 * (1 + CAMERA.clockPpm / 1_000_000)]
    expect(Math.abs(seen - right), `at ${atS} s`).toBeLessThan(PICTURE_MS)
  }
})

test("how loud a sound is comes out as ffmpeg measures it, at its own time", async ({ recordings, filmFiles, tools, engine, folder }) => {
  const energyOf = async (path: string, kind: "Recording" | "Sound", track: number) => {
    const file = join(folder, "loudness")
    await engine.do("loudness", { path, kind, track, file })
    return new Float32Array(Uint8Array.from(await readFile(file)).buffer)
  }
  // It sounds on and on, so no part of it is left out of its loudness.
  const music = await energyOf(recordings["two-sounds.mkv"], "Recording", 1)
  expect(Math.abs(music.length - 120)).toBeLessThanOrEqual(1)
  const mean = music.reduce((sum, value) => sum + value, 0) / music.length
  expect(Math.abs(-0.691 + 10 * Math.log10(mean) - (await measured(tools.ffmpeg, recordings["two-sounds.mkv"], 1, ON_BOTH_SIDES)).lufs)).toBeLessThanOrEqual(0.1)
  const bell = await energyOf(filmFiles["bell.wav"], "Sound", 0)
  expect(bell).toHaveLength(15)
  expect(bell[0]).toBeGreaterThan((bell[14] ?? 1) * 100)
})

test("a voice with an uneven fan is quieter between the words and after them, as long as before, and at the same time", async ({ filmFiles, tools, engine, folder }) => {
  const [recording, levels, file] = [join(folder, "gap.mkv"), join(folder, "levels"), join(folder, "voice-0-Medium.mkv")]
  await engine.do("levels", { path: filmFiles["voice-with-fan.mp4"], kind: "Recording", track: 0, file: levels })
  const { length: wholeLength } = await readFile(levels)
  await ffmpegDoes(tools, folder, "-i", filmFiles["voice-with-fan.mp4"], "-filter_complex", `${WITH_AN_UNEVEN_FAN},${WITH_A_GAP}`, "-c:a", "pcm_s16le", recording)
  await engine.do("levels", { path: recording, kind: "Recording", track: 0, file: levels })
  const shares: number[] = []
  await engine.do("clean", { path: recording, track: 0, strength: "Medium", levels, file }, share => shares.push(share))
  expect(shares.length).toBeGreaterThan(0)
  expect(shares).toEqual(shares.toSorted((one, other) => one - other))
  expect((await readdir(folder)).toSorted()).toEqual(["gap.mkv", "levels", "voice-0-Medium.mkv"])
  const cleanLevels = join(folder, "clean-levels")
  await engine.do("levels", { path: file, kind: "Recording", track: 0, file: cleanLevels })
  const [before, after] = [await readFile(levels), await readFile(cleanLevels)]
  const aloneLevels = ALONE_S * 100
  expect(Math.abs(before.length - wholeLength - aloneLevels - DROPPED_LEVELS)).toBeLessThanOrEqual(1)
  expect(Math.abs(after.length - before.length)).toBeLessThanOrEqual(1)

  // A level is a third of a decibel. The fan is what the quiet tenth of all moments holds, and the voice what the loud tenth does.
  const shareOf = (all: Buffer, share: number) => all.toSorted()[Math.floor(all.length * share)] ?? 0
  const [fanLess, voiceLess] = [0.1, 0.9].map(share => (shareOf(before, share) - shareOf(after, share)) / 3)
  expect(fanLess).toBeGreaterThan(12)
  expect(Math.abs(voiceLess ?? Infinity)).toBeLessThan(6)
  // Alone, the fan isn't taken for a quiet voice and made louder again.
  const [aloneBefore, aloneAfter] = [before, after].map(all => shareOf(all.subarray(before.length - aloneLevels), 0.5))
  expect(((aloneBefore ?? 0) - (aloneAfter ?? 0)) / 3).toBeGreaterThan(12)
  // Moved by one level or more, the two would fit each other better.
  const middle = (all: Buffer) => all.reduce((sum, level) => sum + level, 0) / all.length
  const [beforeMean, afterMean] = [middle(before), middle(after)]
  const alike = (later: number) => before.reduce((sum, level, at) => sum + (level - beforeMean) * ((after[at + later] ?? afterMean) - afterMean), 0)
  expect(alike(0)).toBe(Math.max(...[-3, -2, -1, 0, 1, 2, 3].map(alike)))

  const lufs = await engine.do("lufs", { path: file, kind: "Recording", track: 0 })
  expect(Math.abs((lufs ?? 0) - (await measured(tools.ffmpeg, file, 0, ON_BOTH_SIDES)).lufs)).toBeLessThanOrEqual(0.1)
})

test("a song that no page can decode gets a file that every page can, and the others are read as they are", async ({ filmFiles, tools, engine, folder }) => {
  for (const name of SONGS) {
    const file = join(folder, `${name}.mkv`)
    expect(await engine.do("readable", { path: filmFiles[name], file }), name).toBe(name === "song-lossless.m4a")
  }
  const made = join(folder, "song-lossless.m4a.mkv")
  const { stdout } = await run({ file: tools.ffprobe, args: ["-v", "error", "-of", "csv=p=0", "-show_entries", "stream=codec_name:format=format_name", made], env: process.env, cwd: folder }, new AbortController().signal)
  expect(stdout.trim().split(/\r?\n/)).toEqual(["flac", "\"matroska,webm\""])
  const samplesOf = async (path: string) => {
    const raw = join(folder, "samples")
    await ffmpegDoes(tools, folder, "-i", path, "-f", "s16le", raw)
    return readFile(raw)
  }
  expect((await samplesOf(made)).equals(await samplesOf(filmFiles["song-lossless.m4a"]))).toBe(true)
})

test("a song is heard from the moment it is asked for, whatever its encoder put before it, and without a break where its own times jump", async ({ filmFiles, tools, engine, folder }) => {
  const samplesOf = async (...args: readonly string[]) => {
    const raw = join(folder, "samples")
    await ffmpegDoes(tools, folder, ...args, "-map", "0:a:0", "-ar", "8000", "-f", "f32le", raw)
    return new Float32Array(Uint8Array.from(await readFile(raw)).buffer)
  }
  // It beats twice a second, and is heard from the middle between two beats on.
  const song = await samplesOf("-i", filmFiles["song.wav"], "-af", "atrim=start=20.25:end=30.25")
  for (const name of ["song.ogg", "song.mp3"] as const) {
    const heard = await samplesOf("-i", await film(engine, folder, name, { sound: [{ path: filmFiles[name], kind: "Sound", track: 0, startMs: 20_250, endMs: 30_250, atMs: 0, lines: [] }] }))
    // The first moment is softer, because an encoder has to begin.
    const apart = heard.subarray(1_000, song.length).reduce((most, value, at) => Math.max(most, Math.abs(value - (song[at + 1_000] ?? 0))), 0)
    expect(apart, name).toBeLessThan(0.05)
  }
})

test("a quiet film with music is as loud as it should be and has no peak over its limit, and one without sound is silent", async ({ filmFiles, tools, engine, folder }) => {
  const [voice, song] = [filmFiles["voice-with-fan.mp4"], filmFiles["song.mp3"]]
  // What the page reckoned is far off, on purpose: the engine measures the file itself.
  const sound: JobInput<"finish">["sound"] = [
    { path: voice, kind: "Recording", track: 0, startMs: 0, endMs: 10_000, atMs: 0, lines: [[[0, 0.1]]] },
    { path: song, kind: "Sound", track: 0, startMs: 40_000, endMs: 50_000, atMs: 0, lines: [[[0, 0], [2_000, 0.02]], [[5_000, 1], [5_200, 0.126]]] },
  ]
  const usual = await measured(tools.ffmpeg, await film(engine, folder, "usual", { sound, loudness: { liftDb: 15, lufs: -14, peakDb: -1 } }))
  expect(Math.abs(usual.lufs + 14), `${usual.lufs} LUFS`).toBeLessThanOrEqual(1)
  expect(usual.peakDb).toBeLessThanOrEqual(-1)
  // Lower than the limiter holds it, so only turning all of it down can reach it.
  const calm = await measured(tools.ffmpeg, await film(engine, folder, "calm", { sound, loudness: { liftDb: 20, lufs: -14, peakDb: -3 } }))
  expect(calm.peakDb).toBeLessThanOrEqual(-3)

  const silent = await film(engine, folder, "silent", { sound: [], loudness: { liftDb: 0, lufs: -14, peakDb: -1 } })
  expect((await measured(tools.ffmpeg, silent)).peakDb).toBe(-Infinity)
})
