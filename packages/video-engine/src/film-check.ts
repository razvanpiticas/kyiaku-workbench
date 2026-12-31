import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import { AAC_VALUES, framesOf } from "./adts.ts"
import { exactRate, type ExactRate } from "./frame-rate.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { checkJoined } from "./join-check.ts"
import { tableOf } from "./mp4-table.ts"
import { opened, seekTo } from "./open-recording.ts"
import { readPictureIndex } from "./picture-index.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import { RATE } from "./sound-lanes.ts"
import type { Tools } from "./tools.ts"
import { Turns } from "./turns.ts"

type CheckJob = JobInput<"check">
type Place = CheckJob["places"][number]

const MS_PER_SECOND = 1000
/** So many pictures are decoded at each place. One that goes by another encoder's sets, or lacks what it is made from, is wrong from the first on. */
const PICTURES = 5
/** So much of the sound is compared at each place. */
const SOUND_S = 2
/** ffmpeg decodes with several threads itself. */
const PROGRAMS_AT_ONCE = 4
/** A picture's time in the file's head is a whole number of small steps, so it may be this share of a picture off. */
const OFF = 0.1

/** Compares a finished file with what it was made of. See `ENGINE_JOBS`. */
export async function checkFilm(job: CheckJob, tools: Tools, signal: AbortSignal): Promise<JobValue<"check">> {
  const { video, frames, frameRate, places, encoding } = job
  if (encoding && encoding !== "Mp4") return checkJoined(encoding, job, tools, signal)
  const rate = exactRate(frameRate)
  if (!await isTableRight(video, frames, rate)) return { isRight: false, places: [] }
  const turns = new Turns(PROGRAMS_AT_ONCE)
  const heard = turns.take(() => soundIn(video, places.map(({ picture }) => secondsOf(picture, rate)), tools, signal))
  const areRight = await Promise.all(places.map(async place => {
    const wanted = Math.min(PICTURES, place.count)
    const [seen, meant, sound] = await Promise.all([
      turns.take(() => looksOf(["-i", video], secondsOf(place.picture - 0.5, rate), wanted, tools, signal)),
      turns.take(async () => {
        const { from } = place
        if (from.kind === "Stretch") return looksOf(["-f", "h264", "-i", from.file], 0, wanted, tools, signal)
        const { timesMs } = await readPictureIndex(from.index)
        return looksOf(opened(from.path), beforeMs(timesMs, from.fromPicture) / MS_PER_SECOND, wanted, tools, signal)
      }),
      heard,
    ])
    return seen.length === wanted && seen.every((look, picture) => look === meant[picture]) && await isSoundRight(sound, place, rate)
  }))
  const wrong = areRight.flatMap((isRight, place) => isRight ? [] : [place])
  return wrong.length === 0 ? { isRight: true } : { isRight: false, places: wrong }
}

const secondsOf = (picture: number, { pictures, seconds }: ExactRate): number => Math.max(0, picture) * seconds / pictures

/** Between two pictures of a recording, so that none is missed for a rounding. */
function beforeMs(timesMs: Float64Array, picture: number): number {
  const [before, at] = [timesMs[picture - 1], timesMs[picture] ?? 0]
  return before === undefined ? 0 : (before + at) / 2
}

/** Every picture stands at its own time, none twice and none missing, and the sound ends with the last one. */
async function isTableRight(video: string, frames: number, rate: ExactRate): Promise<boolean> {
  const tracks = await tableOf(video)
  const [pictures, sound] = [tracks.find(({ kind }) => kind === "Pictures"), tracks.find(({ kind }) => kind === "Sound")]
  if (!pictures || !sound || pictures.beginMs.length !== frames) return false
  const lengthMs = rate.seconds * MS_PER_SECOND / rate.pictures
  const isInPlace = pictures.beginMs.toSorted().every((at, picture) => Math.abs(at / lengthMs - picture) < OFF)
  return isInPlace && Math.abs(sound.endMs - frames * lengthMs) <= AAC_VALUES * MS_PER_SECOND / RATE
}

/** What pictures of a file look like once they are decoded, from a moment on. Read is from the whole picture before that, as a player does. */
async function looksOf(input: readonly string[], fromS: number, count: number, tools: Tools, signal: AbortSignal): Promise<string[]> {
  try {
    const { output } = await runProgram({
      file: tools.ffmpeg, folder: tools.folder,
      args: ["-hide_banner", "-loglevel", "error", ...fromS === 0 ? [] : seekTo(fromS), ...input, "-map", "0:V:0", "-frames:v", String(count), "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "framemd5", "pipe:1"],
    }, signal)
    return output.toString("utf8").split(/\r?\n/).filter(line => line !== "" && !line.startsWith("#")).map(line => line.split(",").at(-1)?.trim() ?? "")
  } catch (error) {
    // What can't be decoded at all looks like nothing.
    if (error instanceof ProgramFailed) return []
    throw error
  }
}

/** The pieces of sound in the file at some moments, by the value of the film that each begins with. */
async function soundIn(video: string, atS: readonly number[], tools: Tools, signal: AbortSignal): Promise<ReadonlyMap<number, string>> {
  if (atS.length === 0) return new Map()
  const args = ["-v", "error", "-select_streams", "a:0", "-show_data_hash", "md5", "-show_entries", "packet=pts,data_hash", "-read_intervals", atS.map(at => `${at}%+${SOUND_S + 1}`).join(","), "-of", "csv=p=0", video]
  const { output } = await runProgram({ file: tools.ffprobe, args, folder: tools.folder }, signal)
  return new Map(output.toString("utf8").split(/\r?\n/).flatMap(line => {
    const [at, digest] = line.split(",")
    return at === undefined || digest === undefined ? [] : [[Number(at), digest.replace(/^MD5:/, "")] as const]
  }))
}

/** The encoded sound is the same as in the part that it came from, piece by piece, so it also stands where it was put. */
async function isSoundRight(heard: ReadonlyMap<number, string>, { picture, sound }: Place, rate: ExactRate): Promise<boolean> {
  if (!sound) return false
  const { file, startsMs } = sound
  const valuesPerMs = RATE / MS_PER_SECOND
  // Its first piece only leads in, and stands before the part.
  const pieces = framesOf(await readFile(file)).slice(1)
  const partFrom = Math.round(startsMs * valuesPerMs)
  const first = Math.max(0, Math.ceil((secondsOf(picture, rate) * RATE - partFrom) / AAC_VALUES))
  return pieces.slice(first, first + Math.floor(SOUND_S * RATE / AAC_VALUES))
    .every((piece, place) => heard.get(partFrom + (first + place) * AAC_VALUES) === createHash("md5").update(piece).digest("hex"))
}
