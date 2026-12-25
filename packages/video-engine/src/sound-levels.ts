import { rename, rm, writeFile } from "node:fs/promises"

import type { JobInput, SoundPlace } from "./jobs.ts"
import { HEARD_RATE } from "./listen.ts"
import { LEVEL_MS, levelOf, type Levels } from "./loudness.ts"
import { opened } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import { atItsTime, timesOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

const RATE = 48_000
const SAMPLES_FOR_A_LEVEL = RATE * LEVEL_MS / 1000
const SAMPLE_BYTES = 2

/** Writes how loud one sound of a file is, one value for each 10 ms of the file's own time. */
export async function writeLevels({ file, ...sound }: JobInput<"levels">, tools: Tools, signal: AbortSignal): Promise<void> {
  await whole([file], async ([part]) => writeFile(part, await levelsOf(sound, [], tools, signal)))
}

/** Writes the sound itself as the speech model wants it, one channel at its own rate without a header, and in the same go how loud it is. */
export async function writeSound({ path, track, heard, levels }: JobInput<"sound">, tools: Tools, signal: AbortSignal): Promise<void> {
  const sound = { path, kind: "Recording", track } as const
  if (levels === null) {
    await whole([heard], ([part]) => decode(sound, soundOutput(sound, HEARD_RATE, ["-y", part]), () => undefined, tools, signal))
    return
  }
  await whole([levels, heard], async ([levelsPart, heardPart]) => {
    await writeFile(levelsPart, await levelsOf(sound, soundOutput(sound, HEARD_RATE, ["-y", heardPart]), tools, signal))
  })
}

/** Lets files be written under other names, and gives them their own once all of them are whole. */
export async function whole<const Files extends readonly string[]>(files: Files, write: (parts: { readonly [At in keyof Files]: string }) => Promise<void>): Promise<void> {
  const parts = files.map(file => `${file}.part`)
  try {
    await write(parts as { readonly [At in keyof Files]: string })
    for (const file of files) await rename(`${file}.part`, file)
  } catch (error) {
    await Promise.all(parts.map(part => rm(part, { force: true })))
    throw error
  }
}

/** Sound that starts later than the picture gets its silence, so a sample's place is its time. */
export function soundOutput({ kind, track }: Omit<SoundPlace, "path">, rate: number, to: readonly string[]): string[] {
  return ["-map", `0:a:${track}`, "-af", `aresample=${atItsTime(kind)}`, "-ac", "1", "-ar", String(rate), "-f", "s16le", ...to]
}

/** @param also Further outputs of the same reading. */
async function levelsOf(sound: SoundPlace, also: readonly string[], tools: Tools, signal: AbortSignal): Promise<Levels> {
  const loudness = new Loudness()
  await decode(sound, [...soundOutput(sound, RATE, ["pipe:1"]), ...also], bytes => loudness.hear(bytes), tools, signal)
  return loudness.levels()
}

/** Reads a file's sounds, and hands over what goes to the program's own output. */
export async function decode(file: Omit<SoundPlace, "track">, outputs: readonly string[], hear: (bytes: Buffer) => void, tools: Tools, signal: AbortSignal): Promise<void> {
  const program = new RunningProgram({ file: tools.ffmpeg, args: ["-v", "error", ...await timesOf(file, tools, signal), ...opened(file.path, file.kind), ...outputs], folder: tools.folder }, signal)
  program.output.on("data", hear)
  await program.finish()
}

/** Keeps the loudest sample of every 10 ms, and of the sound itself nothing. */
class Loudness {
  readonly #levels: number[] = []
  #peak = 0
  #heard = 0
  /** Half a sample, when a piece ended in the middle of one. */
  #rest: Buffer = Buffer.alloc(0)

  hear(bytes: Buffer): void {
    const all = this.#rest.length === 0 ? bytes : Buffer.concat([this.#rest, bytes])
    const whole = all.length - all.length % SAMPLE_BYTES
    for (let at = 0; at < whole; at += SAMPLE_BYTES) {
      this.#peak = Math.max(this.#peak, Math.abs(all.readInt16LE(at)))
      this.#heard += 1
      if (this.#heard === SAMPLES_FOR_A_LEVEL) this.#keep()
    }
    this.#rest = all.subarray(whole)
  }

  levels(): Levels {
    if (this.#heard > 0) this.#keep()
    return Uint8Array.from(this.#levels)
  }

  #keep(): void {
    this.#levels.push(levelOf(this.#peak))
    this.#peak = 0
    this.#heard = 0
  }
}
