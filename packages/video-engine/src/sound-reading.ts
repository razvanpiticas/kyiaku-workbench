import { z } from "zod"

import type { SoundPlace } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"

/** From this many channels on a sound is made for speakers around the listener: left, right, middle, low, and those behind. */
const SURROUND_CHANNELS = 6
const SURROUND = [[0, 2, 4], [1, 2, 5]] as const
/** How much of a middle or rear speaker goes to each side. The preview mixes the same way. */
const SIDE_SHARE = Math.SQRT1_2

/**
 * Sound whose own times leave more than this unheard, or say it twice, is set right there. Less is how files round. A song in Ogg
 * rounds more, and has no picture to stay with.
 */
const LARGEST_SHIFT_S: Readonly<Record<SoundPlace["kind"], number>> = { Recording: 0.01, Sound: 0.1 }
/** What stands before a file's name for its own times, and for those that count from the first sound in it. */
const OWN_TIMES = ["-copyts"] as const
const FROM_FIRST_SOUND = [...OWN_TIMES, "-start_at_zero"] as const
const MP3 = "mp3"

const soundsSchema = z.object({
  format: z.object({ format_name: z.string() }),
  streams: z.array(z.object({ codec_name: z.string().optional(), channels: z.int().positive().optional() })),
})

/** How one sound of a file is read, so that all of it stands where the preview plays it. */
export interface SoundReading {
  /** What stands before the file's name. */
  readonly times: readonly string[]
  /** The filter that makes two channels of it, as the preview does. */
  readonly stereo: string
}

/** Nothing for a sound that ffmpeg can't read, such as the one that only a phone's maker can. */
export async function readingOf(place: SoundPlace, tools: Tools, signal: AbortSignal): Promise<SoundReading | undefined> {
  const { format, streams } = await probed(place, tools, signal)
  const sound = streams[place.track]
  return sound?.codec_name === undefined || sound.channels === undefined ? undefined : { times: timesIn(format.format_name), stereo: inStereo(sound.channels) }
}

/** The first of the two alone, for whoever takes a sound's channels as they are. */
export async function timesOf(file: Omit<SoundPlace, "track">, tools: Tools, signal: AbortSignal): Promise<readonly string[]> {
  return file.kind === "Recording" ? OWN_TIMES : timesIn((await probed(file, tools, signal)).format.format_name)
}

/** What `aresample` is told so that a sample's place is its time in the file. What is missing in between becomes silence. @param first The place, in values, of the first one that is wanted. */
export function atItsTime(kind: SoundPlace["kind"], first = 0): string {
  return `async=1:min_hard_comp=${LARGEST_SHIFT_S[kind]}:first_pts=${first}`
}

/** An MP3's own times begin with what its encoder put before the sound. A page leaves that out, and counts from the sound on. */
function timesIn(format: string): readonly string[] {
  return format === MP3 ? FROM_FIRST_SOUND : OWN_TIMES
}

async function probed({ path, kind }: Omit<SoundPlace, "track">, tools: Tools, signal: AbortSignal): Promise<z.infer<typeof soundsSchema>> {
  const args = ["-v", "error", "-print_format", "json", "-select_streams", "a", "-show_entries", "format=format_name:stream=codec_name,channels", ...opened(path, kind)]
  const { output } = await runProgram({ file: tools.ffprobe, args, folder: tools.folder }, signal)
  return soundsSchema.parse(JSON.parse(output.toString("utf8")))
}

/** ffmpeg's own way makes a sound with a single channel quieter, and one for many speakers louder. */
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
