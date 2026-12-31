import { createHash } from "node:crypto"
import { rm, writeFile } from "node:fs/promises"

import { AAC_VALUES, piecesOf } from "./adts.ts"
import { makeSound } from "./film-sound.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { heardInPart } from "./loudness-check.ts"
import { ENERGY_MS, SoundEnergy } from "./loudness-file.ts"
import { RunningProgram } from "./running-program.ts"
import { CHANNELS, RATE, VALUES_PER_MS } from "./sound-lanes.ts"
import type { FilmSound } from "./sound-passes.ts"
import type { Tools } from "./tools.ts"
import { pcmHeader } from "./wav.ts"

const BITS_PER_SECOND = "192k"
/** A part is mixed from so much before it on, or its limiter would still hear how it began. */
const LEAD_MS = 2_000
/** So many pieces of AAC are encoded before a part and behind it, and left out: an encoder goes by what lies around a piece. */
const BESIDE = 8
/** So exact is each value of its energy. Its parts are kept with them. */
const ENERGY_DIGITS = 6
const EDGE_VALUES = 10 * VALUES_PER_MS

export type SoundPartJob = Omit<JobInput<"soundPart">, "sounds"> & { readonly sounds: readonly FilmSound[] }

/**
 * Writes what is heard in one part of a film as AAC, so that it fits between the parts beside it without a join that anybody
 * hears. Its first piece only leads in: it belongs to the part before, and a film needs it at its very beginning alone. One that
 * breaks off leaves no file.
 */
export async function writeSoundPart({ sounds, lengthMs, loudness, file, partFromMs, leadMs = LEAD_MS, groups, effects, isPcm, forJoin, edges }: SoundPartJob, tools: Tools, signal: AbortSignal): Promise<JobValue<"soundPart">> {
  const values = Math.round(lengthMs * VALUES_PER_MS)
  const count = Math.ceil(values / AAC_VALUES)
  const encodedFrom = isPcm ? 0 : -BESIDE * AAC_VALUES
  const until = isPcm ? values : (count + BESIDE) * AAC_VALUES
  const format = isPcm ? ["-c:a", "pcm_s24le", "-f", "s24le"] : ["-c:a", "aac", "-aac_coder", "fast", "-b:a", BITS_PER_SECOND, "-f", "adts"]
  const encoder = new RunningProgram({
    file: tools.ffmpeg, folder: tools.folder,
    // Quicker than the encoder's own choice, and nearer to the mix at this many bits.
    args: ["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", String(CHANNELS), "-i", "pipe:0", ...format, "pipe:1"],
  }, signal)
  try {
    const encoded: Buffer[] = []
    encoder.output.on("data", (bytes: Buffer) => encoded.push(bytes))
    const energy = loudness ? null : new SoundEnergy()
    const from = -leadMs * VALUES_PER_MS
    let at = from
    await makeSound({ sounds, groups, effects, partFromMs, from, until }, loudness, tools, signal, async values => {
      if (edges) fadeEdges(values, at, edges)
      energy?.hear(values)
      const early = Math.max(0, encodedFrom - at) * CHANNELS
      at += values.length / CHANNELS
      if (early < values.length) await encoder.give(new Uint8Array(values.buffer, early * Float32Array.BYTES_PER_ELEMENT))
    })
    await encoder.finish()
    const part = isPcm ? Buffer.concat([pcmHeader(values * CHANNELS * 3, RATE, CHANNELS, 3), ...encoded]) : aacOf(encoded, count)
    await writeFile(file, part)
    const heard = energy
      ? { energy: energy.values().subarray(leadMs / ENERGY_MS, Math.ceil((leadMs + lengthMs) / ENERGY_MS)), peakDb: null }
      : await heardInPart({ file, isPcm, forJoin }, values, tools, signal)
    return {
      bytes: part.length, sha256: createHash("sha256").update(part).digest("hex"),
      energy: Array.from(heard.energy, value => Number(value.toPrecision(ENERGY_DIGITS))),
      peakDb: heard.peakDb,
    }
  } catch (error) {
    await rm(file, { force: true })
    throw error
  } finally {
    await encoder.stop()
  }
}

/** Fade the mix after effects and limiting. The preceding sound can still excite an echo inside the selection. */
function fadeEdges(values: Float32Array, at: number, { fromMs, toMs }: NonNullable<SoundPartJob["edges"]>): void {
  const first = Math.round(fromMs * VALUES_PER_MS)
  const last = Math.round(toMs * VALUES_PER_MS) - 1
  if (at >= first + EDGE_VALUES && at + values.length / CHANNELS <= last - EDGE_VALUES) return
  for (let i = 0; i < values.length; i += CHANNELS) {
    const sample = at + i / CHANNELS
    const share = Math.max(0, Math.min(1, (sample - first) / EDGE_VALUES, (last - sample) / EDGE_VALUES))
    for (let channel = 0; channel < CHANNELS; channel++) values[i + channel] = (values[i + channel] ?? 0) * share
  }
}

function aacOf(encoded: Buffer[], count: number): Buffer {
  const pieces = piecesOf(Buffer.concat(encoded)).slice(BESIDE, BESIDE + 1 + count)
  if (pieces.length !== 1 + count) throw new Error(`A part of a sound has ${pieces.length} pieces in place of ${1 + count}`)
  return Buffer.concat(pieces)
}
