import { stat } from "node:fs/promises"

import { run } from "@workbench/programs"
import { z } from "zod"

import { fingerprintOf } from "./fingerprint.ts"
import type { RecordingFacts } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import type { Tools } from "./tools.ts"
import { UnusableFile } from "./unusable-file.ts"

const MS_PER_SECOND = 1000
/** Sound and picture rarely end together. A file whose last moments are nearer to its length than this is whole. */
const SAME_END_MS = 1000
/** Later than any recording ends, so the reader stops at the last place it can go on from. */
const PAST_THE_END = "99999999%"
/** What the reader says of a file that stops inside something. One that was sent as a stream names no length either, and is whole. */
const STOPS_INSIDE = /ended prematurely/
const HDR_TRANSFERS: ReadonlySet<string> = new Set(["smpte2084", "arib-std-b67"])
const FULL_TURN = 360
const QUARTER_TURN = 90

const share = z.string().regex(/^\d+[/:]\d+$/).transform(text => {
  const [above = 0, below = 0] = text.split(/[/:]/).map(Number)
  return below === 0 ? 0 : above / below
})
const seconds = z.coerce.number().nonnegative()
const streamSchema = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  pix_fmt: z.string().optional(),
  width: z.int().optional(),
  height: z.int().optional(),
  sample_aspect_ratio: share.optional(),
  avg_frame_rate: share.optional(),
  r_frame_rate: share.optional(),
  color_transfer: z.string().optional(),
  disposition: z.object({ attached_pic: z.int().optional() }).optional(),
  tags: z.object({ title: z.string().optional(), alpha_mode: z.string().optional(), ALPHA_MODE: z.string().optional() }).optional(),
  side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
})
type Stream = z.infer<typeof streamSchema>
const probeSchema = z.object({ streams: z.array(streamSchema), format: z.object({ start_time: z.coerce.number().optional(), duration: seconds.optional() }) })

const SHOWN = "format=start_time,duration:stream=codec_type,codec_name,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,color_transfer"
  + ",pix_fmt:stream_disposition=attached_pic:stream_tags=title,alpha_mode,ALPHA_MODE:stream_side_data=rotation"

/** Reads what a recording is, without changing it. Throws `UnusableFile` for one that can't be edited. */
export async function readRecording(path: string, tools: Tools, signal: AbortSignal): Promise<RecordingFacts> {
  const [{ size }, fingerprint, { streams, format }] = await Promise.all([stat(path), fingerprintOf(path), probe(path, tools, signal)])
  // A cover is kept in the file like a video of one picture.
  const picture = streams.find(({ codec_type, disposition }) => codec_type === "video" && disposition?.attached_pic !== 1)
  const sounds = streams.filter(({ codec_type }) => codec_type === "audio")
  if (!picture) throw new UnusableFile(sounds.length > 0 ? "NoPicture" : "CantBeRead", "The file has no picture")
  const claimedMs = format.duration === undefined ? undefined : ((format.start_time ?? 0) + format.duration) * MS_PER_SECOND
  const { isCutOff, lengthMs } = await readEnd({ path, claimedMs, pictureIndex: streams.indexOf(picture) }, tools, signal)
  const frameRate = picture.avg_frame_rate || picture.r_frame_rate || 0
  if (lengthMs <= 0 || frameRate <= 0) throw new UnusableFile("CantBeRead", "The file has no picture that lasts")
  return {
    fingerprint, sizeBytes: size, lengthMs, ...shapeOf(picture), frameRate: Number(frameRate.toFixed(3)), isCutOff,
    isHdr: HDR_TRANSFERS.has(picture.color_transfer ?? ""),
    videoCodec: picture.codec_name,
    isSeeThrough: picture.tags?.alpha_mode === "1" || picture.tags?.ALPHA_MODE === "1" || /^(yuva|rgba|argb|bgra|abgr|gbrap)/.test(picture.pix_fmt ?? ""),
    soundTracks: sounds.map(({ tags }, index) => ({ index, name: tags?.title?.trim() || null })),
  }
}

async function probe(path: string, tools: Tools, signal: AbortSignal): Promise<z.infer<typeof probeSchema>> {
  const { code, stdout, stderr } = await ffprobe(["-print_format", "json", "-show_entries", SHOWN, ...opened(path)], tools, signal)
  if (code !== 0) throw new UnusableFile("CantBeRead", stderr)
  return probeSchema.parse(JSON.parse(stdout))
}

/** The size as it is watched: with the turn that the camera wrote down, and with pixels that aren't square drawn out. */
function shapeOf({ width = 0, height = 0, sample_aspect_ratio, side_data_list }: Stream): Pick<RecordingFacts, "width" | "height" | "rotation"> {
  if (width === 0 || height === 0) throw new UnusableFile("CantBeRead", "The picture has no size")
  const wide = Math.round(width * (sample_aspect_ratio || 1))
  // ffmpeg counts against the clock, everybody else with it.
  const against = side_data_list?.find(({ rotation }) => rotation !== undefined)?.rotation ?? 0
  const quarters = Math.round(((FULL_TURN - against) % FULL_TURN) / QUARTER_TURN) % 4
  const rotation = ([0, 90, 180, 270] as const)[quarters]
  if (rotation === undefined) throw new Error(`A picture turned by ${against} degrees`)
  return quarters % 2 === 0 ? { width: wide, height, rotation } : { width: height, height: wide, rotation }
}

interface Ending {
  readonly path: string
  /** Where the file says that it ends. A recording program writes it last, so one that crashed never did. */
  readonly claimedMs: number | undefined
  readonly pictureIndex: number
}

/** How far the recording can be used. */
async function readEnd({ path, claimedMs, pictureIndex }: Ending, tools: Tools, signal: AbortSignal): Promise<Pick<RecordingFacts, "lengthMs" | "isCutOff">> {
  const last = await lastPackets(path, ["-read_intervals", PAST_THE_END], tools, signal)
  // Nothing stands where the file says that its end is. Then only reading all of it finds the last whole picture.
  const { ends, stopsInside } = last.ends.has(pictureIndex) ? last : await lastPackets(path, [], tools, signal)
  const endMs = Math.max(0, ...ends.values())
  const isWhole = claimedMs === undefined ? !stopsInside : endMs >= claimedMs - SAME_END_MS
  return { isCutOff: !isWhole, lengthMs: Math.round(isWhole ? Math.min(claimedMs ?? endMs, endMs) : ends.get(pictureIndex) ?? 0) }
}

/** When the last packet of each track ends that can still be read. */
async function lastPackets(path: string, where: readonly string[], tools: Tools, signal: AbortSignal): Promise<{ readonly ends: ReadonlyMap<number, number>, readonly stopsInside: boolean }> {
  const { stdout, stderr } = await ffprobe([...where, "-show_entries", "packet=stream_index,pts_time,duration_time", "-of", "csv=p=0", ...opened(path)], tools, signal)
  const ends = new Map<number, number>()
  for (const line of stdout.split("\n")) {
    const [track, start, length] = line.trim().split(",").map(Number)
    if (track === undefined || start === undefined || !Number.isFinite(start)) continue
    const endMs = (start + (length !== undefined && Number.isFinite(length) ? length : 0)) * MS_PER_SECOND
    ends.set(track, Math.max(ends.get(track) ?? 0, endMs))
  }
  return { ends, stopsInside: STOPS_INSIDE.test(stderr) }
}

function ffprobe(args: readonly string[], tools: Tools, signal: AbortSignal) {
  return run({ file: tools.ffprobe, args: ["-v", "warning", ...args], env: process.env, cwd: tools.folder, endsWithUs: true }, signal)
}
