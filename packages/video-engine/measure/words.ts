import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { HeardPart } from "@workbench/contracts"
import { z } from "zod"

import { hearRecording } from "../src/hear-recording.ts"
import { HEARD_RATE } from "../src/listen.ts"
import { LONG_PAUSE_MS, type Pause } from "../src/pauses.ts"
import { runProgram } from "../src/run-program.ts"
import { writeSound } from "../src/sound-levels.ts"
import { readTools } from "../src/tools.ts"
import { wavOf } from "../src/wav.ts"
import { WhisperListener } from "../src/whisper-listener.ts"
import { compareWords, FILLERS, plainWords, withoutFillers, type Compared } from "./compare-words.ts"
import { Marks, matchMarks, type Matched } from "./marks.ts"

/**
 * Compares what the engine hears with the text of the largest Whisper model, with ffmpeg's own pauses and with the "um"s
 * that a person marked, and says how long an hour takes.
 *
 *     pnpm measure:words [settings.json] [name ...]
 *
 * Recordings and their texts are private, so everything about them stands in a settings file that Git
 * ignores. The largest model's text is made once, and kept beside the settings.
 */
const Settings = z.object({
  /** The folder of the video tools, as `pnpm video-tools` leaves it. */
  tools: z.string(),
  /** A whisper-cli that may use the graphics card, and the largest model, for the text that counts as right. */
  yardstick: z.object({ program: z.string(), folder: z.string(), model: z.string() }),
  recordings: z.array(z.object({ name: z.string(), path: z.string(), language: z.string() })).nonempty(),
})
type Settings = z.infer<typeof Settings>
type Recording = Settings["recordings"][number]

interface Measured {
  readonly minutes: number
  readonly seconds: number
  readonly words: Compared
  readonly pauses: Matched
  readonly fillers: Matched | undefined
}

const MEASURED_THREADS = 6
/** Two programs agree on a pause when they share at least half of it. */
const SHARED_PAUSE = 0.5
const SAMPLE_BYTES = 2
const SILENCE = /silence_start: (-?[\d.]+)[\s\S]*?silence_end: ([\d.]+)/g

const folder = join(import.meta.dirname, "..", "..", "..", "artifacts", "measure-words")
const [settingsFile = join(folder, "settings.json"), ...names] = process.argv.slice(2)
const settings = Settings.parse(JSON.parse(await readFile(settingsFile, "utf8")))
/** Where the page for marking saves them. */
const marks = await readFile(join(folder, "..", "filler-marks", "marks.json"), "utf8").then((text) => Marks.parse(JSON.parse(text)), (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined
  throw error
})
const tools = await readTools(settings.tools)
const listener = new WhisperListener({ ...tools.speech, folder: tools.folder, threads: MEASURED_THREADS })
const never = new AbortController().signal

const all: Measured[] = []
for (const recording of settings.recordings.filter(({ name }) => names.length === 0 || names.includes(name))) {
  const measured = await measure(recording)
  report(recording.name, [measured])
  all.push(measured)
}
report("all", all)

async function measure(recording: Recording): Promise<Measured> {
  const work = await mkdtemp(join(tmpdir(), "measure-words-"))
  try {
    const sound = { heard: join(work, "heard"), levels: join(work, "levels") }
    await writeSound({ path: recording.path, kind: "Recording", track: 0, ...sound }, tools, never)
    const samples = await readSamples(sound.heard)
    const lengthMs = Math.floor(samples.length / HEARD_RATE * 1000)
    const right = plainWords([await yardstickOf(recording, samples)])
    const parts: HeardPart[] = []
    const began = performance.now()
    await hearRecording({ ...sound, lengthMs, language: recording.language, after: -1 }, listener, never, (part) => parts.push(part))
    const seconds = (performance.now() - began) / 1000
    const words = parts.flatMap((part) => part.words)
    const marked = marks?.recordings[recording.name]
    return {
      minutes: lengthMs / 60_000,
      seconds,
      words: compareWords(withoutFillers(right), withoutFillers(plainWords(words.map(({ text }) => text)))),
      pauses: matchPauses(await pausesByFfmpeg(recording.path), parts.flatMap((part) => part.pauses)),
      fillers: marked?.isDone
        ? matchMarks(marked.marks, words.filter(({ text, startMs }) => isFiller(text) && startMs >= marked.fromMs && startMs < marked.toMs))
        : undefined,
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function readSamples(file: string): Promise<Int16Array> {
  const bytes = Uint8Array.from(await readFile(file))
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / SAMPLE_BYTES))
}

async function yardstickOf({ name, language }: Recording, samples: Int16Array): Promise<string> {
  const file = join(folder, "yardstick", `${name}.txt`)
  if (await access(file).then(() => true, () => false)) return readFile(file, "utf8")
  const { program, folder: models, model } = settings.yardstick
  // Without -mc 0 this model says "thank you for watching" again and again in a silence.
  const args = ["-m", model, "-l", language, "-mc", "0", "--vad", "-vm", join(tools.folder, tools.speech.voiceDetection), "-otxt", "-of", "-", "-f", "-"]
  const { output } = await runProgram({ file: program, args, folder: models, input: wavOf(samples, HEARD_RATE) }, never)
  await mkdir(join(folder, "yardstick"), { recursive: true })
  await writeFile(file, output)
  return output.toString("utf8")
}

/** The pauses over 0.7 s that ffmpeg itself counts in the first sound. */
async function pausesByFfmpeg(path: string): Promise<Pause[]> {
  const { log } = await runProgram({ file: tools.ffmpeg, folder: tools.folder, args: ["-v", "info", "-nostats", "-i", path, "-map", "0:a:0", "-af", `silencedetect=noise=-35dB:duration=${LONG_PAUSE_MS / 1000}`, "-f", "null", "-"] }, never)
  return [...log.matchAll(SILENCE)].map(([, from, to]) => ({ startMs: Math.max(0, Number(from) * 1000), endMs: Number(to) * 1000 }))
}

function matchPauses(right: readonly Pause[], found: readonly Pause[]): Matched {
  const isSame = (a: Pause, b: Pause): boolean =>
    Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs) >= SHARED_PAUSE * Math.max(a.endMs - a.startMs, b.endMs - b.startMs)
  return { marked: right.length, found: found.length, right: right.filter((one) => found.some((other) => isSame(one, other))).length }
}

function isFiller(text: string): boolean {
  const [word, ...more] = plainWords([text])
  return word !== undefined && more.length === 0 && FILLERS.has(word)
}

function report(name: string, measured: readonly Measured[]): void {
  const sum = (value: (one: Measured) => number): number => measured.reduce((total, one) => total + value(one), 0)
  const share = (part: number, whole: number): string => whole === 0 ? "none" : `${(100 * part / whole).toFixed(1)} of 100`
  const minutes = sum((one) => one.minutes)
  const heard = measured.flatMap(({ fillers }) => fillers ?? [])
  const total = (value: (one: Matched) => number): number => heard.reduce((all, one) => all + value(one), 0)
  console.log([
    `${name}: ${minutes.toFixed(1)} minutes`,
    `words right ${share(sum(({ words }) => words.of - words.wrong), sum(({ words }) => words.of))}`,
    `an hour takes ${(sum((one) => one.seconds) / minutes).toFixed(1)} minutes`,
    `pauses found ${share(sum(({ pauses }) => pauses.right), sum(({ pauses }) => pauses.marked))}, ${sum(({ pauses }) => pauses.found)} in all`,
    heard.length === 0
      ? "ums not marked yet"
      : `ums found ${share(total((one) => one.right), total((one) => one.marked))}, wrong ${share(total((one) => one.found - one.right), total((one) => one.found))}`,
  ].join("; "))
}
