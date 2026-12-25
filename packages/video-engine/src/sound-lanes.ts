import { opened } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import { addSound, neededOf, type FileValues, type Sides } from "./sound-mix.ts"
import { fileEndMs, soundPasses, type FilmSound, type SoundPass } from "./sound-passes.ts"
import { atItsTime, readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

/** Every file is read at the rate that the film is written in. */
export const RATE = 48_000
const VALUES_PER_MS = RATE / 1000
const CHANNELS = 2
const VALUE_BYTES = 4
const PAIR_BYTES = CHANNELS * VALUE_BYTES
/** A pass begins this much earlier, because the first piece of a compressed sound is whole only with the ones before it. */
const BEFORE_MS = 500
/** A pass reads this much more than it needs, because sound comes in pieces. */
const MARGIN_S = 1

/** Sounds that never overlap, in the film's order. It is asked for one piece of the film after the other, from the beginning on. */
export class SoundLane {
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #left: { readonly pass: SoundPass, readonly sound: FilmSound }[]
  /** The reader is missing for a sound that can't be read. It is silent, as it is in the preview. */
  #reading: { readonly pass: SoundPass, readonly reader: PassReader | undefined } | undefined

  constructor(sounds: readonly FilmSound[], tools: Tools, signal: AbortSignal) {
    this.#tools = tools
    this.#signal = signal
    this.#left = soundPasses(sounds).flatMap(pass => pass.sounds.map(sound => ({ pass, sound })))
  }

  /** Adds what is heard of it to the piece that begins at the film's value `at`. */
  async addTo(mix: Sides, at: number): Promise<void> {
    const end = at + mix.left.length
    for (let next = this.#left[0]; next && next.sound.fromMs * VALUES_PER_MS < end; next = this.#left[0]) {
      const { pass, sound } = next
      const heard = await (await this.#open(pass))?.read(...neededOf(sound, at, mix.left.length, RATE))
      if (heard) addSound(mix, at, sound, heard)
      if (sound.toMs * VALUES_PER_MS > end) break
      this.#left.shift()
    }
  }

  async close(): Promise<void> {
    await this.#reading?.reader?.close()
    this.#reading = undefined
  }

  async #open(pass: SoundPass): Promise<PassReader | undefined> {
    if (this.#reading?.pass !== pass) {
      await this.close()
      this.#reading = { pass, reader: await PassReader.open(pass, this.#tools, this.#signal) }
    }
    return this.#reading.reader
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

  private constructor(program: RunningProgram, from: number) {
    this.#program = program
    this.#pieces = (program.output as AsyncIterable<Buffer>)[Symbol.asyncIterator]()
    this.#at = from
  }

  static async open(pass: SoundPass, tools: Tools, signal: AbortSignal): Promise<PassReader | undefined> {
    const reading = await readingOf(pass, tools, signal)
    if (!reading) return undefined
    const fromS = Math.max(0, Math.min(...pass.sounds.map(({ fileFromMs }) => fileFromMs)) - BEFORE_MS) / 1000
    const untilS = Math.max(...pass.sounds.map(fileEndMs)) / 1000
    // ffmpeg counts this in the values that come in, so the rate has to be the right one before.
    const first = Math.round(fromS * RATE)
    const program = new RunningProgram({
      file: tools.ffmpeg, folder: tools.folder,
      args: [
        "-v", "error", ...reading.times, ...fromS === 0 ? [] : ["-seek_timestamp", "1", "-ss", String(fromS)], "-t", String(untilS - fromS + MARGIN_S), ...opened(pass.path, pass.kind),
        "-map", `0:a:${pass.track}`, "-af", `${reading.stereo},aresample=${RATE},aresample=${RATE}:${atItsTime(pass.kind, first)}`, "-f", "f32le", "pipe:1",
      ],
    }, signal)
    return new PassReader(program, first)
  }

  /** The values from one of the file up to another. Those that the file doesn't have are missing. */
  async read(from: number, until: number): Promise<FileValues> {
    // What lies before is let go of piece by piece: a film can skip an hour of its recording.
    do this.#drop(from - this.#at)
    while (this.#at + this.#rest.length / PAIR_BYTES < until && await this.#more())
    const pairs = Math.floor(Math.min(this.#rest.length / PAIR_BYTES, Math.max(0, until - this.#at)))
    const [left, right] = [new Float32Array(pairs), new Float32Array(pairs)]
    for (let pair = 0; pair < pairs; pair += 1) {
      left[pair] = this.#rest.readFloatLE(pair * PAIR_BYTES)
      right[pair] = this.#rest.readFloatLE(pair * PAIR_BYTES + VALUE_BYTES)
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
