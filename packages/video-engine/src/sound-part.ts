import { createHash } from "node:crypto"
import { rm, writeFile } from "node:fs/promises"

import { AAC_VALUES, piecesOf } from "./adts.ts"
import { makeSound } from "./film-sound.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { peakOf } from "./loudness-check.ts"
import { ENERGY_MS, SoundEnergy } from "./loudness-file.ts"
import { RunningProgram } from "./running-program.ts"
import { CHANNELS, RATE, VALUES_PER_MS } from "./sound-lanes.ts"
import type { FilmSound } from "./sound-passes.ts"
import type { Tools } from "./tools.ts"

const BITS_PER_SECOND = "192k"
/** A part is mixed from so much before it on, or its limiter would still hear how it began. */
const LEAD_MS = 2_000
/** So many pieces of AAC are encoded before a part and behind it, and left out: an encoder goes by what lies around a piece. */
const BESIDE = 8
/** So exact is each value of its energy. Its parts are kept with them. */
const ENERGY_DIGITS = 6

export type SoundPartJob = Omit<JobInput<"soundPart">, "sounds"> & { readonly sounds: readonly FilmSound[] }

/**
 * Writes what is heard in one part of a film as AAC, so that it fits between the parts beside it without a join that anybody
 * hears. Its first piece only leads in: it belongs to the part before, and a film needs it at its very beginning alone. One that
 * breaks off leaves no file.
 */
export async function writeSoundPart({ sounds, lengthMs, loudness, file }: SoundPartJob, tools: Tools, signal: AbortSignal): Promise<JobValue<"soundPart">> {
  const count = Math.ceil(Math.round(lengthMs * VALUES_PER_MS) / AAC_VALUES)
  const encodedFrom = -BESIDE * AAC_VALUES
  const encoder = new RunningProgram({
    file: tools.ffmpeg, folder: tools.folder,
    // Quicker than the encoder's own choice, and nearer to the mix at this many bits.
    args: ["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", String(CHANNELS), "-i", "pipe:0", "-c:a", "aac", "-aac_coder", "fast", "-b:a", BITS_PER_SECOND, "-f", "adts", "pipe:1"],
  }, signal)
  try {
    const encoded: Buffer[] = []
    encoder.output.on("data", (bytes: Buffer) => encoded.push(bytes))
    const energy = new SoundEnergy()
    const from = -LEAD_MS * VALUES_PER_MS
    let at = from
    await makeSound({ sounds, from, until: (count + BESIDE) * AAC_VALUES }, loudness, tools, signal, async values => {
      energy.hear(values)
      const early = Math.max(0, encodedFrom - at) * CHANNELS
      at += values.length / CHANNELS
      if (early < values.length) await encoder.give(new Uint8Array(values.buffer, early * Float32Array.BYTES_PER_ELEMENT))
    })
    await encoder.finish()
    const pieces = piecesOf(Buffer.concat(encoded)).slice(BESIDE, BESIDE + 1 + count)
    if (pieces.length !== 1 + count) throw new Error(`A part of a sound has ${pieces.length} pieces in place of ${1 + count}`)
    const part = Buffer.concat(pieces)
    await writeFile(file, part)
    const heard = energy.values().subarray(LEAD_MS / ENERGY_MS, Math.ceil((LEAD_MS + lengthMs) / ENERGY_MS))
    return {
      bytes: part.length, sha256: createHash("sha256").update(part).digest("hex"),
      energy: Array.from(heard, value => Number(value.toPrecision(ENERGY_DIGITS))),
      // Where no peak is held, nobody asks how high it is.
      peakDb: loudness && await peakOf(file, tools, signal),
    }
  } catch (error) {
    await rm(file, { force: true })
    throw error
  } finally {
    await encoder.stop()
  }
}
