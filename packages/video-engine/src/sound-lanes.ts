import { opened, seekTo } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import { addSound, neededOf, type FileValues, type Sides, type SoundMix } from "./sound-mix.ts"
import { fileEndMs, soundPasses, type FilmSound, type SoundPass } from "./sound-passes.ts"
import { atItsTime } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

/** Every file is read at the rate that the film is written in. */
export const RATE = 48_000
export const VALUES_PER_MS = RATE / 1000
export const CHANNELS = 2
const PAIR_BYTES = CHANNELS * Float32Array.BYTES_PER_ELEMENT
/** A pass begins this much earlier, because the first piece of a compressed sound is whole only with the ones before it. */
const BEFORE_MS = 500
/** A pass reads this much more than it needs, because sound comes in pieces. */
const MARGIN_S = 1

/** Sounds that never overlap, in the film's order. It is asked for one piece of the film after the other, from the beginning on. */
export class SoundLane {
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #passes: readonly SoundPass[]
  readonly #left: { readonly pass: number, readonly sound: FilmSound }[]
  /** The passes that are read now, by their numbers. */
  readonly #readers = new Map<number, PassReader>()
  readonly #closed: Promise<void>[] = []

  constructor(sounds: readonly FilmSound[], tools: Tools, signal: AbortSignal) {
    this.#tools = tools
    this.#signal = signal
    this.#passes = soundPasses(sounds)
    this.#left = this.#passes.flatMap((pass, number) => pass.sounds.map(sound => ({ pass: number, sound })))
  }

  /** Begins to read, before anybody asks. */
  begin(): void {
    if (this.#passes.length > 0) this.#reader(0)
  }

  /** Adds what is heard of it to the piece that begins at the film's value `at`. */
  async addTo(mix: Sides, at: number, effects?: SoundMix): Promise<void> {
    const end = at + mix.left.length
    for (let next = this.#left[0]; next && next.sound.fromMs * VALUES_PER_MS < end; next = this.#left[0]) {
      const { pass, sound } = next
      const heard = await this.#reader(pass).read(...neededOf(sound, at, mix.left.length, RATE))
      if (effects) effects.add(mix, at, sound, heard)
      else addSound(mix, at, sound, heard)
      if (sound.toMs * VALUES_PER_MS > end) break
      this.#left.shift()
    }
  }

  async close(): Promise<void> {
    for (const number of this.#readers.keys()) this.#close(number)
    await Promise.all(this.#closed)
  }

  /** The next pass begins to read meanwhile, so nobody waits for it either. */
  #reader(number: number): PassReader {
    for (const before of this.#readers.keys()) if (before < number) this.#close(before)
    const [reader] = [number, number + 1].map(one => {
      const pass = this.#passes[one]
      const known = this.#readers.get(one) ?? (pass && new PassReader(pass, this.#tools, this.#signal))
      if (known) this.#readers.set(one, known)
      return known
    })
    if (!reader) throw new Error(`A sound has no pass ${number}`)
    return reader
  }

  #close(number: number): void {
    const reader = this.#readers.get(number)
    this.#readers.delete(number)
    if (reader) this.#closed.push(reader.close())
  }
}

/** One sound of a file, read forwards once. */
class PassReader {
  readonly #program: RunningProgram
  readonly #pieces: AsyncIterator<Buffer>
  /** What was read and may still be needed. Its first pair of values is number `#at` of the file. */
  #rest: Buffer = Buffer.alloc(0)
  #at: number
  #hasEnded = false

  constructor({ path, kind, track, reading, sounds }: SoundPass, tools: Tools, signal: AbortSignal) {
    const fromS = Math.max(0, Math.min(...sounds.map(({ fileFromMs }) => fileFromMs)) - BEFORE_MS) / 1000
    const untilS = Math.max(...sounds.map(fileEndMs)) / 1000
    // ffmpeg counts this in the values that come in, so the rate has to be the right one before.
    this.#at = Math.round(fromS * RATE)
    this.#program = new RunningProgram({
      file: tools.ffmpeg, folder: tools.folder,
      args: [
        "-v", "error", ...reading.times, ...fromS === 0 ? [] : seekTo(fromS), "-t", String(untilS - fromS + MARGIN_S), ...opened(path, kind),
        "-map", `0:a:${track}`, "-af", `${reading.stereo},aresample=${RATE},aresample=${RATE}:${atItsTime(kind, this.#at)}`, "-f", "f32le", "pipe:1",
      ],
    }, signal)
    this.#pieces = this.#program.outputInPieces()
  }

  /** The values from one of the file up to another. Those that the file doesn't have are missing. */
  async read(from: number, until: number): Promise<FileValues> {
    // What lies before is let go of piece by piece: a film can skip an hour of its recording.
    do this.#drop(from - this.#at)
    while (this.#at + this.#rest.length / PAIR_BYTES < until && await this.#more())
    const pairs = Math.floor(Math.min(this.#rest.length / PAIR_BYTES, Math.max(0, until - this.#at)))
    const [left, right] = [new Float32Array(pairs), new Float32Array(pairs)]
    // Copied, because a value has to stand at a multiple of its own length in memory.
    const values = new Float32Array(Uint8Array.from(this.#rest.subarray(0, pairs * PAIR_BYTES)).buffer)
    for (let pair = 0; pair < pairs; pair += 1) {
      left[pair] = values[pair * CHANNELS] ?? 0
      right[pair] = values[pair * CHANNELS + 1] ?? 0
    }
    return { first: this.#at, rate: RATE, left, right }
  }

  async close(): Promise<void> {
    await this.#program.stop()
  }

  #drop(pairs: number): void {
    const gone = Math.max(0, Math.min(pairs, Math.floor(this.#rest.length / PAIR_BYTES)))
    this.#rest = this.#rest.subarray(gone * PAIR_BYTES)
    this.#at += gone
  }

  async #more(): Promise<boolean> {
    if (this.#hasEnded) return false
    const { value, done } = await this.#pieces.next() as IteratorResult<Buffer, undefined>
    if (done) {
      this.#hasEnded = true
      // One that broke off is an error, not silence.
      await this.#program.ended
      return false
    }
    this.#rest = this.#rest.length === 0 ? value : Buffer.concat([this.#rest, value])
    return true
  }
}
