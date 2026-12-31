import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import type { HeardPart } from "@workbench/contracts"
import { z } from "zod"

import { hearRecording } from "../src/hear-recording.ts"
import { HEARD_RATE } from "../src/listen.ts"
import { writeSound } from "../src/sound-levels.ts"
import { readTools } from "../src/tools.ts"
import { WhisperListener } from "../src/whisper-listener.ts"
import { CUT_KINDS, lossesOf, silencesAmong, type CutLoss, type Silences } from "./cut-loss.ts"

/**
 * Cuts every word, sentence and "um" of recordings by itself and says how much of the neighbours is lost, how much of the cut
 * words stays and how loud the join is. Where nobody wrote down the edges it only says how many silences lie in a word.
 *
 *     pnpm measure:edges <folder> [name ...]
 *
 * The folder holds `<name>.mkv` with `<name>.json`, as `edge-speech.py` makes them. Sounds of one kind are called `<kind>-<rest>`.
 */
const Words = z.array(z.object({ text: z.string(), startMs: z.number(), endMs: z.number(), sentence: z.number() }))

const MEASURED_THREADS = 6
const SAMPLE_BYTES = 2
const LANGUAGE = "en"
const ENDING = ".mkv"
/** What somebody hears, and what is a syllable. */
const LIMITS_MS = [40, 100] as const

const [folder, ...names] = process.argv.slice(2)
if (folder === undefined) throw new Error("Name the folder with the sounds")
const tools = await readTools(join(import.meta.dirname, "..", "..", "..", "artifacts", "video-tools", "video-tools"))
const listener = new WhisperListener({ ...tools.speech, folder: tools.folder, threads: MEASURED_THREADS })
const never = new AbortController().signal

const files = await readdir(folder)
const sounds = files.filter((file) => file.endsWith(ENDING)).map((file) => basename(file, ENDING))
const measured: { readonly kind: string, readonly losses: readonly CutLoss[], readonly silences: Silences }[] = []
for (const name of sounds.filter((name) => names.length === 0 || names.includes(name))) {
  const work = await mkdtemp(join(tmpdir(), "measure-edges-"))
  try {
    const sound = { heard: join(work, "heard"), levels: join(work, "levels") }
    await writeSound({ path: join(folder, name + ENDING), kind: "Recording", track: 0, ...sound }, tools, never)
    const lengthMs = Math.floor((await stat(sound.heard)).size / SAMPLE_BYTES / HEARD_RATE * 1000)
    const parts: HeardPart[] = []
    await hearRecording({ ...sound, lengthMs, language: LANGUAGE, after: -1 }, listener, never, (part) => parts.push(part))
    const words = parts.flatMap((part) => part.words)
    const levels = await readFile(sound.levels)
    if (words.some(({ startMs, endMs }, at) => endMs <= startMs || startMs < (words[at - 1]?.endMs ?? 0))) throw new Error(`Words of ${name} overlap or have no time`)
    const right = files.includes(`${name}.json`) ? Words.parse(JSON.parse(await readFile(join(folder, `${name}.json`), "utf8"))) : []
    measured.push({ kind: name.replace(/-.*/, ""), losses: lossesOf(right, words, levels), silences: silencesAmong(words, levels) })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

for (const [kind, all] of Map.groupBy(measured, (one) => one.kind)) {
  for (const cut of CUT_KINDS) report(`${kind}, ${cut}`, all.flatMap(({ losses }) => losses.filter((loss) => loss.kind === cut)))
  const sum = (count: (silences: Silences) => number): number => all.reduce((total, { silences }) => total + count(silences), 0)
  if (sum((silences) => silences.all) > 0) console.log(`${kind}: a word reaches over ${percent(sum(({ inAWord }) => inAWord), sum((silences) => silences.all))} silences, ${sum((silences) => silences.all)} in all`)
}

function report(name: string, losses: readonly CutLoss[]): void {
  if (losses.length === 0) return
  const lengths = (values: readonly number[]): string =>
    `${(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(0)} ms, ${LIMITS_MS.map((limit) => `over ${limit} ms ${share(values, (value) => value > limit)}`).join(", ")}`
  const joins = losses.map(({ joinDecibels }) => joinDecibels).sort((a, b) => a - b)
  console.log([
    `${name}: ${losses.length} cuts`,
    `lost of the neighbours ${lengths(losses.map(({ lostMs }) => lostMs))}`,
    `left of the cut words ${lengths(losses.map(({ leftMs }) => leftMs))}`,
    `join ${joins[Math.floor(joins.length / 2)]?.toFixed(0)} dB under loud speech`,
  ].join("; "))
}

function share(values: readonly number[], isMeant: (value: number) => boolean): string {
  return percent(values.filter(isMeant).length, values.length)
}

function percent(part: number, whole: number): string {
  return `${(100 * part / whole).toFixed(0)} of 100`
}
