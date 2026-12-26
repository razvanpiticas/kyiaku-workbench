import { writeFile } from "node:fs/promises"

import { z } from "zod"

import { AAC_VALUES, framesOf } from "./adts.ts"
import { FilmParts } from "./film-parts.ts"
import { FLV_BEGIN, FLV_STARTS_AT_MS, flvTimeOf, pictureTag, soundHead, soundTag, videoHead } from "./flv.ts"
import { exactRate, type ExactRate } from "./frame-rate.ts"
import { FilmSets, StretchSets } from "./h264-sets.ts"
import { beginsPicture, kindOf, UNIT, unitsOf } from "./h264-units.ts"
import type { JobHears, JobInput, JobNews } from "./jobs.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import { RATE } from "./sound-lanes.ts"
import { srtOf, vttOf } from "./subtitle-files.ts"
import type { Tools } from "./tools.ts"

type FilmJob = JobInput<"film">

const MS_PER_SECOND = 1000
/** "A new picture begins." Two whole pictures in a row may have the same number, one from each encoder, and VLC would take them for one. */
const NEW_PICTURE = Buffer.from([9, 0xf0])
/** The one head stands before the pictures, so its room is kept free: this much for each picture and piece of sound, and for the rest. */
const HEAD_BYTES_EACH = 40
const HEAD_BYTES = 65_536
/** The same colours for all sets: BT.709, brightness from 16 to 235. And the level that the pictures really have: a chip may name a higher one, which small players refuse. */
const ONE_COLOUR = "video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:level=auto"

const picturesSchema = z.object({ streams: z.tuple([z.object({ nb_frames: z.coerce.number().int() })]) })

/** A film whose head lacks the sets of a stretch that came later. */
class NewEncoder extends Error {}

interface FilmPicture {
  readonly units: readonly Buffer[]
  /** Whether it needs no other one. */
  readonly isWhole: boolean
}

/**
 * Makes the finished file and its subtitles from its parts, and encodes nothing again. The pictures may come from any encoders:
 * each one's sets get numbers of their own and all stand in the file's one head. Players follow no other way.
 */
export async function writeFilm(job: FilmJob, hear: (listener: (told: JobHears<"film">) => void) => void, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"film">) => void): Promise<void> {
  const { pictures, video, subtitles, lines, frames } = job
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
    hear(there => parts.arrived(there))
    await new FilmWriter(job, parts, tools, signal, tell).write()
  } finally {
    signal.removeEventListener("abort", stop)
  }
  const written = await picturesIn(video, tools, signal)
  if (written !== frames) throw new Error(`The film has ${written} pictures in place of ${frames}`)
  if (!subtitles) return
  await writeFile(subtitles.srt, srtOf(lines))
  await writeFile(subtitles.vtt, vttOf(lines))
}

class FilmWriter {
  readonly #job: FilmJob
  readonly #parts: FilmParts
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #tell: (news: JobNews<"film">) => void
  readonly #rate: ExactRate
  readonly #sets = new FilmSets()
  #told = 0

  constructor(job: FilmJob, parts: FilmParts, tools: Tools, signal: AbortSignal, tell: (news: JobNews<"film">) => void) {
    this.#job = job
    this.#parts = parts
    this.#tools = tools
    this.#signal = signal
    this.#tell = tell
    this.#rate = exactRate(job.frameRate)
  }

  /** The head has to name all sets, and stands before everything. So a stretch of another encoder than all before it begins the file anew. */
  async write(): Promise<void> {
    for (;;) {
      try {
        await this.#writeOnce()
        return
      } catch (error) {
        if (!(error instanceof NewEncoder)) throw error
      }
    }
  }

  async #writeOnce(): Promise<void> {
    const { pictures } = this.#job
    const sound = new FilmSound(this.#parts, this.#job.sounds)
    let program: RunningProgram | undefined
    let [setCount, picture, bytes] = [0, 0, 0]
    try {
      for (const [index, { frames, uses }] of pictures.entries()) {
        const stretch = await waitedFor(this.#parts.read({ what: "Picture", index }), program)
        const shown = this.#picturesOf(stretch, frames).slice(0, uses)
        if (!program) {
          setCount = this.#sets.count
          program = new RunningProgram({ file: this.#tools.ffmpeg, args: this.#arguments(), folder: this.#tools.folder }, this.#signal)
          await program.give(Buffer.concat([FLV_BEGIN, videoHead(this.#sets.all), soundHead()]))
        }
        if (this.#sets.count !== setCount) throw new NewEncoder()
        const tags: Buffer[] = []
        for (const { units, isWhole } of shown) {
          const atMs = flvTimeOf(picture, this.#rate)
          tags.push(...await waitedFor(sound.upTo(atMs), program), pictureTag(units, atMs, isWhole))
          picture += 1
        }
        await program.give(Buffer.concat(tags))
        bytes += stretch.length
        this.#wrote(bytes + sound.bytes)
      }
      if (!program) throw new Error("A film without a stretch can't be written")
      await program.give(Buffer.concat(await waitedFor(sound.upTo(Infinity), program)))
      await program.finish()
      this.#wrote(bytes + sound.bytes)
    } finally {
      await program?.stop()
    }
  }

  /** The pictures of a stretch, pointing at the film's sets. */
  #picturesOf(stretch: Buffer, expected: number): FilmPicture[] {
    const sets = new StretchSets(this.#sets)
    const pictures: { readonly units: Buffer[], readonly isWhole: boolean }[] = []
    for (const unit of unitsOf(stretch)) {
      const kept = sets.take(unit)
      if (!kept) continue
      if (beginsPicture(unit)) pictures.push({ units: pictures.length === 0 ? [NEW_PICTURE] : [], isWhole: kindOf(unit) === UNIT.wholeSlice })
      pictures.at(-1)?.units.push(kept)
    }
    if (pictures.length !== expected) throw new Error(`A stretch of a film has ${pictures.length} pictures in place of ${expected}`)
    return pictures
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
    const soundFrames = Math.ceil(frames * seconds / pictures * RATE / AAC_VALUES) + 1
    return [
      "-hide_banner", "-loglevel", "error", "-y", "-copyts", "-f", "flv", "-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0", "-c", "copy",
      // Every picture on its exact place, which whole milliseconds can't say.
      "-bsf:v", `h264_metadata=${ONE_COLOUR}:tick_rate=${pictures * 2}/${seconds},setts=time_base=${seconds}/${pictures}:pts=PTS-${FLV_STARTS_AT_MS}:dts=DTS-${FLV_STARTS_AT_MS}:duration=${MS_PER_SECOND * seconds / pictures}`,
      // The first piece of sound only leads in, so it stands before the film.
      "-bsf:a", `setts=time_base=1/${RATE},setts=pts=(N-1)*${AAC_VALUES}:dts=(N-1)*${AAC_VALUES}:duration=${AAC_VALUES}`,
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

  /** The pieces that begin up to a moment, since the last call. A film has a picture and what is heard with it side by side. */
  async upTo(atMs: number): Promise<Buffer[]> {
    const tags: Buffer[] = []
    for (;;) {
      const standsMs = FLV_STARTS_AT_MS + Math.round((this.#number - 1) * AAC_VALUES * MS_PER_SECOND / RATE)
      if (standsMs > atMs) return tags
      const frame = await this.#frame()
      if (!frame) return tags
      tags.push(soundTag(frame, standsMs))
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

/** Waits for a part, and hears at once when ffmpeg ends meanwhile, such as on a full disk. */
async function waitedFor<Part>(part: Promise<Part>, program: RunningProgram | undefined): Promise<Part> {
  if (!program) return part
  return Promise.race([part, program.ended.then((): never => { throw new Error("ffmpeg ended before the film did") })])
}

/** How many pictures a finished file names in its head. */
async function picturesIn(video: string, tools: Tools, signal: AbortSignal): Promise<number> {
  const args = ["-v", "error", "-print_format", "json", "-select_streams", "v", "-show_entries", "stream=nb_frames", video]
  const { output } = await runProgram({ file: tools.ffprobe, args, folder: tools.folder }, signal)
  return picturesSchema.parse(JSON.parse(output.toString("utf8"))).streams[0].nb_frames
}
