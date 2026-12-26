import { access, mkdir, rename } from "node:fs/promises"
import { join } from "node:path"

import { runProgram } from "../src/run-program.ts"
import type { Tools } from "../src/tools.ts"

/** The films that `pnpm measure:exports` has made: what they are made of and what lies on them. */

const ROOT = join(import.meta.dirname, "..", "..", "..")
const RECORDINGS = join(ROOT, "artifacts", "video-recordings")
/** Somebody speaks for a minute. The recording says it again and again. */
const VOICE = join(ROOT, "packaging", "video-tools", "sample.mp4")

/** In words, for whoever reads the times. */
export const MEASURED_FILM = "20 minutes in 1080p at 30 pictures a second"

const MS_PER_SECOND = 1000
const FRAME_RATE = 30
const RECORDING_MS = 21 * 60 * MS_PER_SECOND
/** All cuts take out so much together, whatever their number: every film is 20 minutes long. */
const CUT_AWAY_MS = 60 * MS_PER_SECOND
const TITLES = { count: 30, lengthMs: 4 * MS_PER_SECOND }
const ZOOMS = { count: 30, lengthMs: 5 * MS_PER_SECOND }
/** So long after a cut a title or a zoom begins. */
const AFTER_A_CUT_MS = 1000
const WORD_MS = 400
/** The cut word is said in the first minute, so most of the sound lies behind it. */
const WORD_IS_AFTER_MS = 25 * MS_PER_SECOND
/** The title that is corrected stands in the middle of the film. */
const WRONG_TITLE = TITLES.count / 2

interface Range {
  readonly startMs: number
  readonly endMs: number
}

/** What lies on a film, in the recording's own time, and the files that are made of it one after the other. */
interface TestProject {
  readonly cuts: readonly Range[]
  readonly titles: readonly (Range & { readonly text: string })[]
  readonly zooms: readonly Range[]
  readonly exports: readonly {
    readonly name: string
    /** What is changed of the film before this file is made. */
    readonly change: null | { readonly title: { readonly text: string, readonly corrected: string } } | { readonly cut: Range }
  }[]
}

/** The film with cuts alone, and the one with titles and zooms, which is corrected twice after its first file. */
export function testProjects(cutCount: number): TestProject[] {
  const everyMs = RECORDING_MS / cutCount
  const cuts = Array.from({ length: cutCount }, (_, place): Range => {
    const startMs = Math.round((place + 0.5) * everyMs)
    return { startMs, endMs: startMs + Math.round(CUT_AWAY_MS / cutCount) }
  })
  // What lies between two cuts. A title that a cut goes through would be shorter than the others.
  const parts = cuts.slice(1).map(({ startMs }, place): Range => ({ startMs: cuts[place]?.endMs ?? 0, endMs: startMs }))
  const thingCount = TITLES.count + ZOOMS.count
  const longestMs = AFTER_A_CUT_MS + Math.max(TITLES.lengthMs, ZOOMS.lengthMs)
  if (parts.length < thingCount || parts.some(({ startMs, endMs }) => endMs - startMs < longestMs)) throw new Error(`With ${cutCount} cuts there is no place for ${thingCount} titles and zooms`)
  const taken = new Set<number>()
  const placeOf = (thing: number, lengthMs: number): Range => {
    const place = Math.floor((thing + 0.5) * parts.length / thingCount)
    taken.add(place)
    const startMs = (parts[place]?.startMs ?? 0) + AFTER_A_CUT_MS
    return { startMs, endMs: startMs + lengthMs }
  }
  const titles = Array.from({ length: TITLES.count }, (_, number) => ({ text: `Step ${number + 1} of ${TITLES.count}`, ...placeOf(2 * number, TITLES.lengthMs) }))
  const zooms = Array.from({ length: ZOOMS.count }, (_, number) => placeOf(2 * number + 1, ZOOMS.lengthMs))
  const said = parts.find(({ startMs }, place) => startMs > WORD_IS_AFTER_MS && !taken.has(place))
  const wrong = titles[WRONG_TITLE]
  if (!said || !wrong) throw new Error(`With ${cutCount} cuts nothing is left between two of them that can be corrected`)
  const wordMs = Math.round((said.startMs + said.endMs - WORD_MS) / 2)
  return [
    { cuts, titles: [], zooms: [], exports: [{ name: "Measured with cuts only", change: null }] },
    { cuts, titles, zooms, exports: [
      { name: "Measured with titles and zooms", change: null },
      { name: "Measured after one word of a title was changed", change: { title: { text: wrong.text, corrected: wrong.text.replace("Step", "Part") } } },
      { name: "Measured after one spoken word was cut", change: { cut: { startMs: wordMs, endMs: wordMs + WORD_MS } } },
    ] },
  ]
}

/**
 * The recording of all three, made once: 21 minutes in 1080p at 30 pictures and 8 Mbit a second, as a recording program streams.
 *
 * @param wholePictureEvery After how many pictures one comes that needs no other.
 */
export async function testRecording(tools: Tools, wholePictureEvery: number, signal: AbortSignal): Promise<string> {
  const name = `measured-${wholePictureEvery}.mp4`
  const path = join(RECORDINGS, name)
  if (await access(path).then(() => true, () => false)) return path
  await mkdir(RECORDINGS, { recursive: true })
  const unfinished = join(RECORDINGS, `unfinished-${name}`)
  // A made picture has nothing of a camera's or a screen's fine noise, and would need far less than 8 Mbit.
  const picture = `testsrc2=size=1920x1080:rate=${FRAME_RATE},noise=alls=6:allf=t,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv`
  const encoded = ["-c:v", "libx264", "-preset", "veryfast", "-b:v", "8M", "-maxrate", "8M", "-bufsize", "16M", "-g", String(wholePictureEvery), "-keyint_min", String(wholePictureEvery), "-sc_threshold", "0", "-c:a", "aac", "-b:a", "160k"]
  await runProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-v", "error", "-y", "-f", "lavfi", "-i", picture, "-stream_loop", "-1", "-i", VOICE, "-map", "0:v", "-map", "1:a:0", "-t", String(RECORDING_MS / MS_PER_SECOND), ...encoded, unfinished],
  }, signal)
  await rename(unfinished, path)
  return path
}
