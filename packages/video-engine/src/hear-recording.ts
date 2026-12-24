import { open, readFile, type FileHandle } from "node:fs/promises"

import type { HeardPart } from "@workbench/contracts"

import { HEARD_RATE, type Listener } from "./listen.ts"
import { LEVEL_MS, quietLevel, type Levels } from "./loudness.ts"
import { partsOf } from "./parts.ts"
import { pausesOf, quietStretches } from "./pauses.ts"
import { atQuietPoints } from "./quiet-points.ts"

const SAMPLE_BYTES = 2
const SAMPLES_FOR_A_MS = HEARD_RATE / 1000
/** The shortest quiet place at which a recording is parted. */
const PARTED_BY_MS = 200

interface Sound {
  /** The file with its loudness. */
  readonly levels: string
  /** The file with its samples. */
  readonly heard: string
  readonly lengthMs: number
  /** A language's code, or "auto" for the one that is heard first. */
  readonly language: string
  /** The last part that is written already; minus one when none is. The same sound is always parted in the same places. */
  readonly after: number
}

/** Writes down one sound of a recording, and tells each part as soon as it is there. */
export async function hearRecording({ levels: levelsFile, heard, lengthMs, language: asked, after }: Sound, listener: Listener, signal: AbortSignal, tell: (part: HeardPart) => void): Promise<void> {
  const written = await readFile(levelsFile)
  const quiet = quietLevel(written)
  const levels = asLongAs(lengthMs, written)
  const file = await open(heard)
  try {
    let language = asked
    for (const times of partsOf(lengthMs, quietStretches(levels, quiet, PARTED_BY_MS)).slice(after + 1)) {
      const samples = await samplesOf(file, times.fromMs, times.toMs)
      const speech = samples.length === 0 ? { language, words: [] } : await listener.hear({ ...times, samples }, language, signal)
      signal.throwIfAborted()
      // What was heard first counts for the whole recording. A part in which nobody speaks says nothing about it.
      if (speech.words.length > 0) language = speech.language
      const words = atQuietPoints(speech.words, levels, times)
      // A pause can go on in the next part. It belongs whole to the one in which it begins.
      const pauses = pausesOf(levels, quiet, words).filter(({ startMs }) => startMs >= times.fromMs && startMs < times.toMs)
      tell({ ...times, language: speech.language, words, pauses })
    }
  } finally {
    await file.close()
  }
}

/** The recording's own length counts: where its sound ends earlier it is silent, and what is heard after its end is left out. */
function asLongAs(lengthMs: number, levels: Levels): Levels {
  const all = new Uint8Array(Math.ceil(lengthMs / LEVEL_MS))
  all.set(levels.subarray(0, all.length))
  return all
}

async function samplesOf(file: FileHandle, fromMs: number, toMs: number): Promise<Int16Array> {
  const samples = new Int16Array((toMs - fromMs) * SAMPLES_FOR_A_MS)
  const { bytesRead } = await file.read(samples, 0, samples.byteLength, fromMs * SAMPLES_FOR_A_MS * SAMPLE_BYTES)
  return samples.subarray(0, Math.floor(bytesRead / SAMPLE_BYTES))
}
