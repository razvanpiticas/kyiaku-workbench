import { Readable } from "node:stream"

import { describedIn, FLV_BEGIN, setsDescribedIn, videoHead } from "./flv.ts"
import { tagsIn } from "./flv-reader.ts"
import type { ExactRate } from "./frame-rate.ts"
import { runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"

/** The same colours for all sets: BT.709, brightness from 16 to 235. And the level that the pictures really have: a chip may name a higher one, which small players refuse. */
const ONE_COLOUR = "video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:level=auto"

/**
 * What describes the pictures of a film, with the same colours and the film's rate in all of its sets. ffmpeg changes them. It
 * would take every picture apart for that, and no picture holds a set, so it gets the first one alone and not the whole film.
 *
 * @param described What `describedIn` says of the sets.
 * @param picture The film's first one, as `pictureTag` gives it.
 */
export async function inOneColour(described: Buffer, picture: readonly Buffer[], { pictures, seconds }: ExactRate, tools: Tools, signal: AbortSignal): Promise<Buffer> {
  const { output } = await runProgram({
    file: tools.ffmpeg, folder: tools.folder, input: [Buffer.concat([FLV_BEGIN, ...videoHead(described), ...picture])],
    args: ["-hide_banner", "-loglevel", "error", "-copyts", "-f", "flv", "-i", "pipe:0", "-map", "0:v:0", "-c", "copy", "-bsf:v", `h264_metadata=${ONE_COLOUR}:tick_rate=${pictures * 2}/${seconds}`, "-f", "flv", "pipe:1"],
  }, signal)
  // Of the profile and the level of all sets ffmpeg says only the first one's.
  for await (const tag of tagsIn(Readable.from([output]).iterator())) if (tag.kind === "Head") return describedIn(setsDescribedIn(tag.described))
  throw new Error("ffmpeg didn't say what describes the pictures of a film")
}
