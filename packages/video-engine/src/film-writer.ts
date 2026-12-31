import { writeFile } from "node:fs/promises"

import { AAC_VALUES, framesOf } from "./adts.ts"
import { FilmParts } from "./film-parts.ts"
import { BeginAnew, FilmPictures } from "./film-pictures.ts"
import { describedIn, FLV_BEGIN, FLV_STARTS_AT_MS, flvTimeOf, pictureTag, soundHead, soundTag, videoHead } from "./flv.ts"
import { exactRate, type ExactRate } from "./frame-rate.ts"
import type { JobHears, JobInput, JobNews } from "./jobs.ts"
import { joinFilm } from "./join-film.ts"
import { inOneColour } from "./one-colour.ts"
import { RunningProgram } from "./running-program.ts"
import { RATE } from "./sound-lanes.ts"
import { srtOf, vttOf } from "./subtitle-files.ts"
import type { Tools } from "./tools.ts"

type FilmJob = JobInput<"film">

const MS_PER_SECOND = 1000
/** The one head stands before the pictures, so its room is kept free: this much for each picture and piece of sound, and for the rest. */
const HEAD_BYTES_EACH = 40
const HEAD_BYTES = 65_536
/** So much is handed to ffmpeg at once: pictures one by one would take longer. */
const GIVEN_BYTES = 1_000_000
/** So many bytes of pictures go ahead of a part of the sound that isn't there yet. They are held, and still written beside it. */
const AHEAD_BYTES = 100_000_000

/**
 * Makes the finished file and its subtitles from its parts and out of recordings, and encodes nothing again. The pictures may come from any encoders:
 * each one's sets get numbers of their own and all stand in the file's one head. Players follow no other way.
 */
export async function writeFilm(job: FilmJob, hear: (listener: (told: JobHears<"film">) => void) => void, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"film">) => void): Promise<void> {
  const { pictures, subtitles, lines, frames } = job
  const ordered = pictures.reduce((sum, { uses }) => sum + uses, 0)
  if (ordered !== frames) throw new Error(`The stretches of a film have ${ordered} pictures in place of ${frames}`)
  const stopped = Promise.withResolvers<never>()
  const stop = () => stopped.reject(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener("abort", stop, { once: true })
  // Nobody may wait for a part just then.
  stopped.promise.catch(() => undefined)
  try {
    const parts = new FilmParts(tell, stopped.promise)
    hear(told => parts.hear(told))
    if (job.encoding && job.encoding !== "Mp4") await joinFilm(job.encoding, job, parts, tools, signal, tell)
    else await new FilmWriter(job, parts, tools, signal, tell).write()
  } finally {
    signal.removeEventListener("abort", stop)
  }
  if (!subtitles) return
  await writeFile(subtitles.srt, srtOf(lines))
  await writeFile(subtitles.vtt, vttOf(lines))
}

class FilmWriter {
  readonly #job: FilmJob
  readonly #parts: FilmParts
  readonly #pictures: FilmPictures
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #tell: (news: JobNews<"film">) => void
  readonly #rate: ExactRate
  #told = 0

  constructor(job: FilmJob, parts: FilmParts, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"film">) => void) {
    this.#job = job
    this.#parts = parts
    this.#pictures = new FilmPictures(job.pictures, parts, tools, signal)
    this.#tools = tools
    this.#signal = signal
    this.#tell = tell
    this.#rate = exactRate(job.frameRate)
  }

  /** The head stands before everything, and has to name the sets of all pictures. So one of an encoder that nobody knew of begins the file anew. And so does sound that is made anew. */
  async write(): Promise<void> {
    for (;;) {
      try {
        await this.#writeOnce()
        return
      } catch (error) {
        if (!(error instanceof BeginAnew)) throw error
      } finally {
        await this.#pictures.rest()
      }
    }
  }

  async #writeOnce(): Promise<void> {
    this.#parts.begin()
    const { sets, heldBack } = await this.#pictures.known()
    const sound = new FilmSound(this.#parts, this.#job.sounds)
    const program = new RunningProgram({ file: this.#tools.ffmpeg, args: this.#arguments(), folder: this.#tools.folder }, this.#signal)
    this.#parts.givenTo(program)
    const tags: Buffer[] = []
    let hasHead = false
    let [bytes, held, ahead] = [0, 0, 0]
    const heardUpTo = async (atMs: number) => {
      const heard = await sound.upTo(atMs)
      if (this.#parts.isOutdated) throw new BeginAnew()
      return heard
    }
    const hear = async (atMs: number) => {
      // From its first piece ffmpeg learns what kind the sound is, so that one stands before the pictures that went ahead.
      if (!sound.hasBegun) tags.unshift(...await heardUpTo(FLV_STARTS_AT_MS))
      // One by one: the sound of a long film may come at once, and no call takes so many arguments.
      for (const tag of await heardUpTo(atMs)) tags.push(tag)
      ahead = 0
    }
    let given = Promise.resolve()
    const give = async () => {
      await given
      const written = bytes + sound.bytes
      held = 0
      // The next pictures are read while ffmpeg takes these.
      given = program.give(Buffer.concat(tags.splice(0))).then(() => this.#wrote(written))
      given.catch(() => undefined)
    }
    try {
      for await (const { units, isWhole, shown, decoded, bytes: ofPicture } of this.#pictures.inOrder()) {
        // None may be decoded after it is shown, so all of them are early by as much as any picture needs.
        const atMs = flvTimeOf(decoded - heldBack, this.#rate)
        const picture = pictureTag(units, atMs, flvTimeOf(shown, this.#rate) - atMs, isWhole)
        if (!hasHead) {
          const described = await inOneColour(describedIn(sets), picture, this.#rate, this.#tools, this.#signal)
          tags.push(FLV_BEGIN, ...videoHead(described), ...soundHead())
          await give()
          hasHead = true
        }
        if (sound.isHere || ahead >= AHEAD_BYTES) await hear(atMs)
        tags.push(...picture)
        const size = units.reduce((sum, { length }) => sum + length, 0)
        bytes += ofPicture
        held += size
        ahead += size
        if (held >= GIVEN_BYTES && sound.hasBegun) await give()
      }
      await hear(Infinity)
      await give()
      await given
      await program.finish()
    } finally {
      await program.stop()
    }
  }

  /** A file that is begun anew says nothing until it is further than before. */
  #wrote(bytes: number): void {
    if (bytes <= this.#told) return
    this.#told = bytes
    this.#tell({ kind: "Wrote", bytes })
  }

  #arguments(): string[] {
    const { frames, video } = this.#job
    const { pictures, seconds } = this.#rate
    const samples = Math.round(frames * seconds * RATE / pictures)
    const soundFrames = Math.ceil(samples / AAC_VALUES) + 1
    // Keep every encoded byte but stop at the last sample of the film, even within an AAC packet.
    const duration = `min(${AAC_VALUES}\\,${samples}-(N-1)*${AAC_VALUES})`
    return [
      "-hide_banner", "-loglevel", "error", "-y", "-copyts", "-f", "flv", "-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0", "-c", "copy",
      // However much later its sound comes, it stands beside the pictures.
      "-max_interleave_delta", "0",
      // Every picture on its exact place, which whole milliseconds can't say.
      "-bsf:v", `setts=time_base=${seconds}/${pictures}:pts=PTS-${FLV_STARTS_AT_MS}:dts=DTS-${FLV_STARTS_AT_MS}:duration=${MS_PER_SECOND * seconds / pictures}`,
      // The first piece of sound only leads in, so it stands before the film.
      "-bsf:a", `setts=time_base=1/${RATE},setts=pts=(N-1)*${AAC_VALUES}:dts=(N-1)*${AAC_VALUES}:duration=${duration}`,
      "-movie_timescale", String(RATE),
      // Without an edit list for the pictures, over which VLC loses the first two.
      "-moov_size", String(HEAD_BYTES + HEAD_BYTES_EACH * (frames + soundFrames)), "-movflags", "negative_cts_offsets", "-f", "mp4", video,
    ]
  }
}

/** The film's sound, piece by piece, out of its parts. */
class FilmSound {
  readonly #parts: FilmParts
  readonly #count: number
  #part = 0
  #frames: readonly Buffer[] = []
  /** The next piece of the part that is read, and the same one's number in the film. */
  #next = 0
  #number = 0
  /** How much of its parts was read. */
  bytes = 0

  constructor(parts: FilmParts, count: number) {
    this.#parts = parts
    this.#count = count
  }

  /** Whether any of it was given. */
  get hasBegun(): boolean {
    return this.#number > 0
  }

  /** Whether nobody waits for its next piece. */
  get isHere(): boolean {
    return this.#next < this.#frames.length || this.#part === this.#count || this.#parts.isSoundHere(this.#part)
  }

  /** The pieces that begin up to a moment, since the last call. A film has a picture and what is heard with it side by side. */
  async upTo(atMs: number): Promise<Buffer[]> {
    const tags: Buffer[] = []
    for (;;) {
      const standsMs = FLV_STARTS_AT_MS + Math.round((this.#number - 1) * AAC_VALUES * MS_PER_SECOND / RATE)
      if (standsMs > atMs) return tags
      const frame = await this.#frame()
      if (!frame) return tags
      tags.push(...soundTag(frame, standsMs))
      this.#next += 1
      this.#number += 1
    }
  }

  async #frame(): Promise<Buffer | undefined> {
    while (this.#next === this.#frames.length) {
      if (this.#part === this.#count) return undefined
      const adts = await this.#parts.read({ what: "Sound", index: this.#part })
      this.bytes += adts.length
      // What only leads in is heard with the part before, so the film has it once.
      this.#frames = framesOf(adts).slice(Math.min(this.#part, 1))
      this.#next = 0
      this.#part += 1
    }
    return this.#frames[this.#next]
  }
}
