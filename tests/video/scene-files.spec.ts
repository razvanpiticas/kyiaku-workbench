import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"

import { run } from "@workbench/programs"

import { orderedParts } from "../../apps/desktop/src/application/editor/film-sound-parts.ts"
import { expect, test } from "./engine.ts"

test("the engine changes speed and pitch, measures that file and hears it in the film", async ({ tools, engine, folder }) => {
  const path = join(folder, "tone.wav")
  const file = join(folder, "voice.wav")
  const bands = join(folder, "measured")
  const beats = join(folder, "beats.json")
  const args = ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000", "-ac", "2", path]
  expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
  const sound = { path, kind: "Sound" as const, track: 0 }
  const as = { lengthMs: 2_000, semitones: 12, speed: [{ atMs: 0, percent: 50, bend: 0 }] }
  await engine.do("makeSound", { ...sound, as, file })
  expect((await engine.do("readSound", { path: file })).lengthMs).toBe(2_000)
  const made = { ...sound, path: file }
  await engine.do("bands", { ...made, file: bands, lengthMs: 2_000 })
  expect((await stat(bands)).size).toBe(200 * 68 * 4)
  const bytes = await readFile(bands)
  const row = new Float32Array(bytes.buffer, bytes.byteOffset + 100 * 68 * 4, 68)
  expect(row[2]).toBeGreaterThan(0.01)
  expect(row[1]).toBeLessThan(0.001)
  expect(row[3]).toBeLessThan(0.001)
  const highest = row.slice(4).indexOf(Math.max(...row.slice(4)))
  expect(Math.abs(highest - 64 * Math.log(880 / 30) / Math.log(16_000 / 30))).toBeLessThan(1.5)
  const beat = await engine.do("beats", { bands, file: beats })
  expect(beat.isSteady).toBe(false)
  expect(JSON.parse(await readFile(beats, "utf8"))).toEqual(beat)
  const alone = await engine.do("hear", { file, fromMs: 300, toMs: 1_300 })
  const film = await engine.do("hear", {
    sounds: [{ ...made, atMs: 500, startMs: 0, endMs: 1_500, group: "voice", lines: [[[0, 1]]] }],
    lengthMs: 2_500, words: [{ text: "One.", fromMs: 500, toMs: 1_000 }], groups: { voice: { share: 0.5, effects: [] } },
  })
  expect(film.bySecond).toHaveLength(3)
  expect(film.lufs).toBeLessThan((alone.lufs ?? -100) - 5)
  expect(film.silences[0]).toMatchObject({ fromMs: 0, toMs: 500 })
  expect(film.words[0]).toMatchObject({ text: "One.", stress: 1 })
  expect(film.sentences[0]?.risesAtEnd).toBe(false)
})

test("a part keeps echoes and a changing gain from the whole mix, with a ten millisecond fade at either end", async ({ tools, engine, folder }) => {
  const path = join(folder, "held.wav")
  const args = ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.1|0.1:s=48000:d=1", path]
  expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
  const tone = { name: "held", path, kind: "Sound" as const, track: 0, startMs: 0, endMs: 800, atMs: 0, group: "room" }
  const groups = { room: { effects: [{ kind: "Echo" as const, values: { delayMs: 500, mix: 1, again: 0 } }], share: 1 } }
  const db = { over: [{ atMs: 0, value: -20, bend: 0 }, { atMs: 1_200, value: 0, bend: 0 }] }
  const effects = [{ kind: "Gain" as const, values: { db } }]
  const make = async (lengthMs: number, soundFromMs?: number) => {
    const [part] = await orderedParts([tone], lengthMs, null, { groups, effects, isPcm: true, soundFromMs })
    if (!part) throw new Error("Missing audio part")
    const file = join(folder, "part-" + lengthMs + ".wav")
    await engine.do("soundPart", { ...part.job, file })
    const bytes = await readFile(file)
    return (atMs: number) => bytes.readIntLE(44 + Math.round(48 * atMs) * 6, 3)
  }
  const atMs = 900.25
  const full = await make(1_250)
  const part = await make(150, atMs)
  expect(part(0)).toBe(0)
  expect(part(75)).toBeGreaterThan(100_000)
  for (const ms of [5, 10, 75, 135, 145]) {
    const share = Math.min(1, ms / 10, (150 - ms) / 10)
    expect(part(ms) / full(atMs + ms)).toBeCloseTo(share, 2)
  }
  expect(part(150 - 1 / 48)).toBe(0)
})

test("pictures at different sizes are compared, and the difference stands beside both", async ({ tools, engine, folder }) => {
  const one = { path: join(folder, "one.png") }
  const other = { path: join(folder, "other.png") }
  for (const [source, path] of [["black:s=96x64", one.path], ["white:s=160x90", other.path]] as const) {
    const args = ["-v", "error", "-f", "lavfi", "-i", "color=c=" + source, "-frames:v", "1", path]
    expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
  }
  const file = join(folder, "compared.png")
  const [summary] = await engine.do("compare", [{ one, other, file }])
  if (!summary) throw new Error("Missing comparison")
  expect(summary.mean).toBeGreaterThan(0.99)
  expect(summary.ssim).toBeLessThan(0.01)
  expect(summary.places).toEqual([{ x: 0, y: 0, width: 1, height: 1 }])
  expect((await readFile(file)).readUInt32BE(16)).toBe(288)
  expect(await engine.do("compare", [{ one, other: one, file: join(folder, "same.png") }])).toEqual([{ mean: 0, largest: 0, ssim: 1, places: [] }])
})

test("comparison keeps rounded frame times, repeats and different orders on both sides", async ({ tools, engine, folder }) => {
  const path = join(folder, "frames.mp4")
  const args = ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=192x128:r=30:d=3", "-c:v", "libx264", "-bf", "3", path]
  expect((await run({ file: tools.ffmpeg, args, env: process.env, cwd: folder }, new AbortController().signal)).code).toBe(0)
  const jobs = [2067, 33, 1667, 67, 2500, 0, 2067].map((atMs, index) => ({
    one: { path, atMs }, other: { path, atMs: index === 2 ? 0 : atMs }, file: join(folder, index + ".png"),
  }))
  const results = await engine.do("compare", jobs)
  expect(results.map(pair => pair.mean > 0)).toEqual([false, false, true, false, false, false, false])
  expect(await readFile(join(folder, "0.png"))).toEqual(await readFile(join(folder, "6.png")))
  // At 33 ms the second frame has not arrived yet (33.333 ms).
  expect(await readFile(join(folder, "1.png"))).toEqual(await readFile(join(folder, "5.png")))
  expect(await readFile(join(folder, "3.png"))).not.toEqual(await readFile(join(folder, "5.png")))
  const late = [{ one: { path, atMs: 2067 }, other: { path, atMs: 2067 }, file: join(folder, "late.png") }]
  await engine.do("compare", late)
  expect(await readFile(join(folder, "late.png"))).toEqual(await readFile(join(folder, "0.png")))
  await expect(engine.do("compare", late)).rejects.toThrow()
})
