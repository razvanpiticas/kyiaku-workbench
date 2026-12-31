import type { ExportOrder } from "@workbench/contracts"
import { expect, test } from "vitest"

import type { ExportSound } from "./export-sound.ts"
import { FilmSoundParts, orderedParts, soundPartsToMake } from "./film-sound-parts.ts"
import type { KeptPart } from "./kept-parts.ts"
import type { SoundPartFacts, SoundPartJob } from "./video-engine.ts"

type Lines = NonNullable<ExportSound["lines"]>

/** Two and a half minutes, which are three parts. */
const LENGTH_MS = 150_000
const heard = (name: string, startMs: number, endMs: number, atMs: number, lines?: Lines): ExportSound => ({ name, path: `${name}.mkv`, kind: "Recording", track: 0, startMs, endMs, atMs, lines })
/** A song under all of it, which gets louder at a moment. */
const song = (louderAtMs: number) => heard("song", 0, LENGTH_MS, 0, [[[0, 0.1], [louderAtMs, 0.1], [louderAtMs + 100, 0.5]]])
const LOUDNESS = { liftDb: 4.5, turnedDownDb: 0 }
const keysOf = async (sounds: readonly ExportSound[], loudness: typeof LOUDNESS | null = LOUDNESS) => (await orderedParts(sounds, LENGTH_MS, loudness)).map(({ key }) => key)
/** Which parts of a film stay, a letter for each: "s" is the same as before, and "n" a new one. */
async function stays(before: readonly ExportSound[], after: readonly ExportSound[]): Promise<string> {
  const [old, now] = [await keysOf(before), await keysOf(after)]
  return now.map((key, index) => key === old[index] ? "s" : "n").join("")
}

test("a part is another one only when something else is heard in it or just beside it", async () => {
  const film = [heard("voice", 0, LENGTH_MS, 0), song(140_000)]
  // A word is cut in the second minute, and everything behind it comes earlier.
  expect(await stays(film, [heard("voice", 0, 70_000, 0), heard("voice", 70_400, LENGTH_MS, 70_000), song(140_000)])).toBe("snn")
  // An encoder and a limiter go by what lies beside a part, and by nothing further away.
  expect(await stays(film, [heard("voice", 0, 62_000, 0), heard("voice", 62_400, LENGTH_MS, 62_000), song(140_000)])).toBe("nnn")
  expect(await stays(film, [heard("voice", 0, LENGTH_MS, 0), song(130_000)])).toBe("ssn")
  // The files lie elsewhere now.
  expect(await stays(film, film.map(sound => ({ ...sound, path: `moved/${sound.path}` })))).toBe("sss")
  // The voice is cleaned by a newer rule, which its name says.
  const cleaned = (rule: number) => [heard("voice", 0, 124_000, 0), heard(`voice 0-Medium-${rule}`, 124_000, LENGTH_MS, 124_000)]
  expect(await stays(cleaned(3), cleaned(4))).toBe("ssn")
  const [louder, turnedDown] = [await keysOf(film, { liftDb: 5, turnedDownDb: 0 }), await keysOf(film, { liftDb: 4.5, turnedDownDb: 0.5 })]
  expect(new Set([...await keysOf(film), ...louder, ...turnedDown, ...await keysOf(film, null)]).size).toBe(12)
})

test("a part gets each sound by its own time, cut off beside it, and as loud as all of the sound says", async () => {
  const camera: ExportSound = { ...heard("camera", 1_000, 101_000, 50_000, [[[50_000, 0], [100_000, 1]], [[0, 0.5], [123_600, 0.5], [123_600, 2]]]), clockPpm: 100 }
  const [, part] = await orderedParts([camera, heard("early", 0, 58_800, 0), heard("short", 500, 508, 70_000), heard("late", 0, 1_000, 124_000)], LENGTH_MS, null)
  expect(part?.job).toEqual({ lengthMs: 60_800, loudness: null, sounds: [
    {
      path: "camera.mkv", kind: "Recording", track: 0, fromMs: -2_000, toMs: 62_800, fileFromMs: expect.closeTo(9_800.88, 6) as number, clockPpm: 100,
      // It stands at the jump, of which it hears only what comes before.
      lines: [[[-2_000, expect.closeTo(0.176, 6)], [39_200, 1], [62_800, 1]], [[-2_000, 0.5], [62_800, 0.5]]],
    },
    // Too short to get as loud as it is.
    { path: "short.mkv", kind: "Recording", track: 0, fromMs: 9_200, toMs: 9_208, fileFromMs: 500, clockPpm: 0, lines: [[[9_200, 0], [9_204, 0.4], [9_204, 0.4], [9_208, 0]]] },
  ] })
  const [first] = await orderedParts([heard("voice", 0, 5_000, 0)], LENGTH_MS, null)
  expect(first?.job.sounds[0]?.lines).toEqual([[[0, 0], [10, 1], [4_990, 1], [5_000, 0]]])
})

test("a bend keeps its endpoints across parts and an echo can reach from the previous part", async () => {
  const music: ExportSound = {
    ...heard("music", 0, LENGTH_MS, 0, [[[0, 0.1, 0.4], [150_000, 1]]]),
    effects: [{ kind: "Gain", values: { db: 6 } }], group: "music", isOnlyWhereVoiceIs: [[0, 1], [70_000, 0.2]],
  }
  const click: ExportSound = { ...heard("click", 0, 500, 55_000), effects: [{ kind: "Echo", values: { delayMs: 1_000, again: 0.5 } }] }
  const groups = { music: { effects: [], share: 0.75 } }
  const [, next] = await orderedParts([music, click], LENGTH_MS, LOUDNESS, { groups }, { effectMemoryMs: effects => effects[0]?.kind === "Echo" ? 10_000 : 0 })
  expect(next?.job).toMatchObject({ groups, partFromMs: 60_800, leadMs: 12_000 })
  expect(next?.job.sounds[0]).toMatchObject({
    group: "music", lines: [[[-60_800, 0.1, 0.4], [89_200, 1]]], effectFromMs: -60_800, effects: music.effects,
  })
  expect(next?.job.sounds[1]).toMatchObject({ fromMs: -5_800, toMs: -5_300 })
  const [, other] = await orderedParts([music, click], LENGTH_MS, LOUDNESS, { groups: { music: { effects: [], share: 1 } } }, { effectMemoryMs: () => 10_000 })
  expect(other?.key).not.toBe(next?.key)
})

test("a selection hears what led up to it, and its edges alone fade even across an internal join", async () => {
  const before = heard("click", 0, 100, 8_000)
  const groups = { music: { share: 1, effects: [{ kind: "Echo" as const, values: { delayMs: 1_000 } }] } }
  const settings = { soundFromMs: 10_000.25, groups }
  const [first, middle, last] = await orderedParts([before], LENGTH_MS, null, settings, { effectMemoryMs: () => 10_000 })
  expect(first?.job).toMatchObject({ partFromMs: 10_000.25, leadMs: 12_000, edges: { toMs: LENGTH_MS } })
  expect(first?.job.sounds[0]).toMatchObject({ fromMs: -2_000.25, toMs: -1_900.25, fileFromMs: 0 })
  expect(middle?.job.partFromMs).toBe(70_800.25)
  expect(middle?.job.edges).toBeUndefined()
  expect(last?.job.edges).toEqual({ fromMs: -121_600, toMs: 28_400 })
  const [plain] = await orderedParts([], 1_000, null)
  const [part] = await orderedParts([], 1_000, null, { soundFromMs: 0 })
  expect(plain?.key).not.toBe(part?.key)
})

test("a film that is too quiet or has too high a peak is made again, twice at most, and every try is kept", async () => {
  const here = new Map<string, KeptPart>()
  let made: SoundPartJob[] = []
  /** What whoever writes the file hears: the number of each part that is here, and "anew". */
  let told: (number | "anew")[] = []
  /** How much quieter a film gets than it was made louder, for each time, and how high its peak is. */
  const film = (...results: readonly { readonly quieterDb: number, readonly peakDb: number }[]) => {
    const tries: number[] = []
    const parts = new FilmSoundParts({
      project: "project", files: { sound: String, move: () => Promise.resolve() },
      kept: {
        find: key => here.get(key), unfinished: key => Promise.resolve(key), forget: () => Promise.resolve(), hold: () => () => undefined, use: () => undefined,
        keep: part => {
          here.set(part.key, { ...part, file: part.key })
          return Promise.resolve(here.get(part.key))
        },
      },
      engine: { soundPart: ({ lengthMs, loudness, ...job }): Promise<SoundPartFacts> => {
        made.push({ lengthMs, loudness, ...job })
        const lift = loudness?.liftDb ?? 0
        if (!tries.includes(lift)) tries.push(lift)
        const { quieterDb = 0, peakDb = 0 } = results[tries.indexOf(lift)] ?? {}
        const lufs = -20 + lift - quieterDb - (loudness?.turnedDownDb ?? 0)
        return Promise.resolve({ bytes: 1, sha256: "a", energy: Array.from({ length: lengthMs / 100 }, () => 10 ** ((lufs + 0.691) / 10)), peakDb })
      } },
    })
    return parts
  }
  const makes = async (film: FilmSoundParts, sounds: readonly ExportSound[], loudness: ExportOrder["loudness"]) => {
    made = []
    told = []
    let [toMake, done] = [0, 0]
    await film.make({ sounds, lengthMs: LENGTH_MS, loudness }, new AbortController().signal, { more: parts => { toMake += parts }, did: () => { done += 1 }, there: index => told.push(index), anew: () => told.push("anew") })
    expect([toMake, done]).toEqual([made.length, made.length])
    return made.map(job => [job.loudness?.liftDb, job.loudness?.turnedDownDb].join("/"))
  }
  const wanted = { liftDb: 6, lufs: -14, peakDb: -1 }
  const voice = [heard("voice", 0, LENGTH_MS, 0)]
  const right = film({ quieterDb: 0.4, peakDb: -1.2 })
  expect(await makes(right, voice, wanted)).toEqual(["6/0", "6/0", "6/0"])
  expect(told).toEqual([0, 1, 2])
  expect(right.keys).toEqual(await keysOf(voice, { liftDb: 6, turnedDownDb: 0 }))

  // 1.3 dB are missing. The peak is 0.35 dB too high, which turns it down by a whole step, and that is made up for.
  here.clear()
  const results = [{ quieterDb: 1.3, peakDb: -0.65 }, { quieterDb: 1.3, peakDb: -1.2 }]
  expect(await makes(film(...results), voice, wanted)).toEqual([...Array<string>(3).fill("6/0"), ...Array<string>(3).fill("8/0.5")])
  // The last part of a try is told only once that try is the right one, so nobody finishes a file with a wrong one.
  expect(told).toEqual([0, 1, "anew", 0, 1, 2])
  // The same film again makes nothing, and one with another word in its last part makes that one alone in each try. So much is known beforehand, up to the first try that isn't here.
  const otherWord = [heard("voice", 0, 130_000, 0), heard("voice", 130_400, 150_400, 130_000)]
  const toMake = async (sounds: readonly ExportSound[]) => (await soundPartsToMake({ sounds, lengthMs: LENGTH_MS, loudness: wanted }, key => here.get(key))).count
  expect([await toMake(voice), await toMake(otherWord)]).toEqual([0, 1])
  expect(await makes(film(...results), voice, wanted)).toEqual([])
  expect(await makes(film(...results), otherWord, wanted)).toEqual(["6/0", "8/0.5"])

  // With the limiter busy a 1 dB lift gained only 0.156 LUFS. The last try needs another 5 dB.
  here.clear()
  const limited = [{ quieterDb: 0.946, peakDb: -1.1 }, { quieterDb: 1.79, peakDb: -1.1 }, { quieterDb: 6.17, peakDb: -1.1 }]
  expect(new Set(await makes(film(...limited), voice, wanted))).toEqual(new Set(["6/0", "7/0", "12/0"]))
  expect(await toMake(voice)).toBe(0)
  expect(await makes(film(), voice, wanted)).toEqual([])

  // Lowering a peak after the limiter must not hide the gain measured across it.
  here.clear()
  const high = [{ quieterDb: 0.5, peakDb: -0.7 }, { quieterDb: 1.3, peakDb: -1.2 }, { quieterDb: 4.5, peakDb: -1.2 }]
  expect(new Set(await makes(film(...high), voice, wanted))).toEqual(new Set(["6/0", "7/0.5", "11/0.5"]))

  // One that never gets there is left as it is after the third time.
  here.clear()
  expect(new Set(await makes(film({ quieterDb: 3, peakDb: -2 }, { quieterDb: 6, peakDb: -2 }, { quieterDb: 9, peakDb: -2 }), voice, wanted))).toEqual(new Set(["6/0", "9/0", "12/0"]))
  // A page from before only wants its sounds put together.
  expect(new Set(await makes(film(), voice, undefined))).toEqual(new Set(["/"]))
})
