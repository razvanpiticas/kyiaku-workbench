import { z } from "zod"

import type { JobInput } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import { fadeAt, heardStretches, soundPasses, type HeardStretch, type SoundPass } from "./sound-passes.ts"
import type { Tools } from "./tools.ts"

const RATE = 48_000
const SAMPLES_PER_MS = RATE / 1000
const CHANNELS = 2
const VALUE_BYTES = 4
const FRAME_BYTES = CHANNELS * VALUE_BYTES
/** The film's sound is mixed in pieces of this many samples. */
const PIECE_SAMPLES = RATE
const BITS_PER_SECOND = "192k"
/** Sound whose own times leave more than this unheard, or say it twice, is set right there. Less is how files round. */
const LARGEST_SHIFT_S = 0.01
/** A pass reads this much more than it needs, because sound comes in pieces. */
const MARGIN_S = 1
/** From this many channels on a sound is made for speakers around the listener: left, right, middle, low, and those behind. */
const SURROUND_CHANNELS = 6
const SURROUND = [[0, 2, 4], [1, 2, 5]] as const
/** How much of a middle or rear speaker goes to each side. The preview mixes the same way. */
const SIDE_SHARE = Math.SQRT1_2

const channelsSchema = z.object({ streams: z.array(z.object({ codec_name: z.string().optional(), channels: z.int().positive().optional() })) })

/** Something that is heard in a film. It gives its sound from the film's beginning on, piece by piece. */
interface SoundSource {
  /** Adds its next samples to a mix of two channels. */
  addTo(mix: Float32Array): Promise<void>
  close(): Promise<void>
}

type FinishJob = Pick<JobInput<"finish">, "sound" | "lengthMs">
type OpenSource = (job: FinishJob, tools: Tools, signal: AbortSignal) => SoundSource

/** Everything that can be heard. Music and effects come beside the recordings. */
const SOUND_SOURCES: readonly OpenSource[] = [({ sound }, tools, signal) => new RecordingSounds(soundPasses(heardStretches(sound)), tools, signal)]

/** Writes the whole sound of a film in one go. A film in which nothing is heard gets silence, which every player expects. */
export async function makeSound(job: FinishJob, file: string, tools: Tools, signal: AbortSignal, onShare: (share: number) => void): Promise<void> {
  const total = Math.round(job.lengthMs * SAMPLES_PER_MS)
  const sources = SOUND_SOURCES.map(open => open(job, tools, signal))
  const encoder = new RunningProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-v", "error", "-y", "-f", "f32le", "-ar", String(RATE), "-ac", String(CHANNELS), "-i", "pipe:0", "-c:a", "aac", "-b:a", BITS_PER_SECOND, file],
  }, signal)
  try {
    for (let at = 0; at < total; at += PIECE_SAMPLES) {
      const mix = new Float32Array(Math.min(PIECE_SAMPLES, total - at) * CHANNELS)
      for (const source of sources) await source.addTo(mix)
      await encoder.give(new Uint8Array(mix.buffer))
      onShare((at + mix.length / CHANNELS) / total)
    }
    await encoder.finish()
  } finally {
    await Promise.all([encoder.stop(), ...sources.map(source => source.close())])
  }
}

/** The recordings' own sounds, cut and in the order of the film, with a fade at both ends of every stretch. */
class RecordingSounds implements SoundSource {
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #left: { readonly pass: SoundPass, readonly stretch: HeardStretch }[]
  #reading: { readonly pass: SoundPass, readonly sound: PassSound } | undefined
  /** The film's next sample. */
  #at = 0

  constructor(passes: readonly SoundPass[], tools: Tools, signal: AbortSignal) {
    this.#tools = tools
    this.#signal = signal
    this.#left = passes.flatMap(pass => pass.stretches.map(stretch => ({ pass, stretch })))
  }

  async addTo(mix: Float32Array): Promise<void> {
    const end = this.#at + mix.length / CHANNELS
    let from = this.#at
    for (let next = this.#left[0]; next && next.stretch.atMs * SAMPLES_PER_MS < end; next = this.#left[0]) {
      const { pass, stretch } = next
      const begins = stretch.atMs * SAMPLES_PER_MS
      const length = (stretch.endMs - stretch.startMs) * SAMPLES_PER_MS
      from = Math.max(from, begins)
      const until = Math.min(end, begins + length)
      const heard = await (await this.#open(pass)).read(stretch.startMs * SAMPLES_PER_MS + from - begins, until - from)
      for (let sample = 0; sample < until - from; sample += 1) {
        const share = fadeAt((from - begins + sample) / SAMPLES_PER_MS, stretch.endMs - stretch.startMs)
        for (let channel = 0; channel < CHANNELS; channel += 1) {
          const place = (from - this.#at + sample) * CHANNELS + channel
          mix[place] = (mix[place] ?? 0) + share * (heard[sample * CHANNELS + channel] ?? 0)
        }
      }
      from = until
      if (until < begins + length) break
      this.#left.shift()
    }
    this.#at = end
  }

  async close(): Promise<void> {
    await this.#reading?.sound.close()
    this.#reading = undefined
  }

  async #open(pass: SoundPass): Promise<PassSound> {
    if (this.#reading?.pass !== pass) {
      await this.close()
      this.#reading = { pass, sound: await PassSound.open(pass, this.#tools, this.#signal) }
    }
    return this.#reading.sound
  }
}

/** The mixed sounds of one recording, read forwards once. */
class PassSound {
  readonly #program: RunningProgram
  readonly #pieces: AsyncIterator<Buffer>
  /** What was read and not asked for yet. Its first sample is number `#at` of the recording. */
  #rest: Buffer = Buffer.alloc(0)
  #at: number
  #hasEnded = false

  private constructor(program: RunningProgram, from: number) {
    this.#program = program
    this.#pieces = (program.output as AsyncIterable<Buffer>)[Symbol.asyncIterator]()
    this.#at = from
  }

  static async open({ path, tracks, stretches }: SoundPass, tools: Tools, signal: AbortSignal): Promise<PassSound> {
    const fromS = Math.min(...stretches.map(({ startMs }) => startMs)) / 1000
    const untilS = Math.max(...stretches.map(({ endMs }) => endMs)) / 1000
    const channels = await channelsOf(path, tools, signal)
    const first = Math.round(fromS * RATE)
    // Only its maker can read the sound that some phones add. It is left out, as it is in the preview.
    const known = tracks.flatMap(track => {
      const count = channels[track]
      return count === undefined ? [] : [{ track, count }]
    })
    const each = known.map(({ track, count }) => `[0:a:${track}]${inStereo(count)},aresample=${RATE}:async=1:min_hard_comp=${LARGEST_SHIFT_S}:first_pts=${first}[t${track}]`)
    const all = `${known.map(({ track }) => `[t${track}]`).join("")}amix=inputs=${known.length}:normalize=0[mix]`
    const silence = `anullsrc=channel_layout=stereo:sample_rate=${RATE},atrim=duration=${untilS - fromS}[mix]`
    const program = new RunningProgram({
      file: tools.ffmpeg, folder: tools.folder,
      args: [
        "-v", "error", "-copyts", ...fromS === 0 ? [] : ["-seek_timestamp", "1", "-ss", String(fromS)], "-t", String(untilS - fromS + MARGIN_S), ...opened(path),
        "-filter_complex", known.length === 0 ? silence : [...each, all].join(";"), "-map", "[mix]", "-f", "f32le", "pipe:1",
      ],
    }, signal)
    return new PassSound(program, first)
  }

  /** The samples from one of the recording on. Where it has none, silence. */
  async read(from: number, count: number): Promise<Float32Array> {
    const heard = Buffer.alloc(count * FRAME_BYTES)
    let filled = 0
    while (filled < heard.length) {
      const skipped = Math.min(this.#rest.length, Math.max(0, from - this.#at) * FRAME_BYTES)
      this.#drop(skipped)
      const taken = this.#at < from ? 0 : Math.min(this.#rest.length, heard.length - filled)
      const whole = taken - taken % FRAME_BYTES
      this.#rest.copy(heard, filled, 0, whole)
      filled += whole
      this.#drop(whole)
      if (filled < heard.length && !await this.#more()) break
    }
    return new Float32Array(heard.buffer, heard.byteOffset, heard.length / VALUE_BYTES)
  }

  async close(): Promise<void> {
    await this.#program.stop()
  }

  #drop(bytes: number): void {
    const whole = bytes - bytes % FRAME_BYTES
    this.#rest = this.#rest.subarray(whole)
    this.#at += whole / FRAME_BYTES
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

/** How many channels each sound of a recording has, and nothing for one that ffmpeg can't read. */
async function channelsOf(path: string, tools: Tools, signal: AbortSignal): Promise<readonly (number | undefined)[]> {
  const args = ["-v", "error", "-print_format", "json", "-select_streams", "a", "-show_entries", "stream=codec_name,channels", ...opened(path)]
  const { output } = await runProgram({ file: tools.ffprobe, args, folder: tools.folder }, signal)
  return channelsSchema.parse(JSON.parse(output.toString("utf8"))).streams.map(({ codec_name, channels }) => codec_name === undefined ? undefined : channels)
}

/** How a sound becomes two channels. ffmpeg's own way makes one with a single channel quieter, and one for many speakers louder. */
function inStereo(channels: number): string {
  if (channels === 1) return "pan=stereo|c0=c0|c1=c0"
  if (channels === 2) return "pan=stereo|c0=c0|c1=c1"
  if (channels < SURROUND_CHANNELS) {
    // Several microphones on one sound: each is heard on both sides.
    const both = Array.from({ length: channels }, (_, channel) => `${1 / channels}*c${channel}`).join("+")
    return `pan=stereo|c0=${both}|c1=${both}`
  }
  const whole = 1 + 2 * SIDE_SHARE
  const [left, right] = SURROUND.map(([own, middle, behind]) => `${1 / whole}*c${own}+${SIDE_SHARE / whole}*c${middle}+${SIDE_SHARE / whole}*c${behind}`)
  return `pan=stereo|c0=${left}|c1=${right}`
}
