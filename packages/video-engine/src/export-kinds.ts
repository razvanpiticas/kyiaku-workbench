import { encodingOf, FILE_ENCODINGS, fitsFormat, type Encoding, type ExportOrder, type FileLimit } from "@workbench/contracts"

import { exactRate } from "./frame-rate.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"

/** One independent stream per stretch. Matroska carries VP9's second (strength) stream through the join. */
type Joined = Exclude<Encoding, "Mp4">
/** Identical settings when measuring a part and when finishing the joined file. */
export const JOINED_SOUND = {
  Aac: ["-c:a", "aac", "-b:a", "192k"],
  Opus: ["-c:a", "libopus", "-b:a", "192k"],
} as const
type Pictures = Pick<ExportOrder, "width" | "height" | "frameRate" | "pictures" | "kind" | "isHdr" | "isFullColour">
const FORMS = {
  Nv12: { name: "nv12", bytes: 1.5 },
  I444: { name: "yuv444p", bytes: 3 },
  I420P10: { name: "yuv420p10le", bytes: 3 },
  Bgra: { name: "bgra", bytes: 4 },
}
const KINDS = {
  Mp4FullColour: ["-c:v", "libx264", "-profile:v", "high444", "-pix_fmt", "yuv444p", "-bf", "0", "-crf", "16"],
  Mp4Hdr: ["-c:v", "libsvtav1", "-preset", "8", "-crf", "22", "-pix_fmt", "yuv420p10le", "-svtav1-params", "lp=2"],
  Mov: ["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", "-alpha_bits", "16"],
  WebM: ["-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0", "-auto-alt-ref", "0", "-lag-in-frames", "0", "-row-mt", "1"],
  Gif: ["-c:v", "ffv1", "-pix_fmt", "bgra"],
  Pictures: ["-c:v", "png", "-pix_fmt", "rgba"],
} as const satisfies Record<Joined, readonly string[]>

export const PQ = "setparams=range=tv:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084"
export const HDR = ["-color_range", "tv", "-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", "smpte2084"]
const NORMAL = "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709"

/** The byte count of one picture handed over by the page. */
export function pictureBytes(pictures: Pictures): number {
  const { width, height } = pictures
  const { form } = FILE_ENCODINGS[encodingOf(pictures)]
  if (pictures.pictures && pictures.pictures.form !== form) throw new Error("The pictures have the wrong colours for this kind of file")
  if ((form === "Nv12" || form === "I420P10") && (width % 2 || height % 2)) throw new Error("These colours need even sides")
  return width * height * FORMS[form].bytes
}

/** The one encoder for this kind, with its input format and its colours explicitly named on the pictures. */
export function joinedEncoder(kind: Joined, { width, height, frameRate, pictures }: Pictures): string[] {
  const rate = exactRate(frameRate)
  const { form } = FILE_ENCODINGS[kind]
  const scale = kind === "Mov" || kind === "WebM" ? "scale=out_color_matrix=bt709:out_range=tv," : ""
  const colours = kind === "Mp4Hdr" ? PQ : NORMAL
  return [
    "-v", "error", "-f", "rawvideo", "-pix_fmt", FORMS[form].name, "-video_size", width + "x" + height,
    "-framerate", rate.pictures + "/" + rate.seconds, "-i", "pipe:0",
    "-vf", scale + colours, ...KINDS[kind],
    ...kind === "WebM" ? ["-pix_fmt", pictures?.isSeeThrough ? "yuva420p" : "yuv420p"] : [],
    ...kind === "Mp4Hdr" ? HDR : [],
    "-f", "matroska", "pipe:1",
  ]
}

/** Before promising a large file, try its size and rate on the encoder installed on this computer. */
export async function tryEncoding(job: FileLimit, tools: Tools, signal: AbortSignal): Promise<boolean> {
  const { width, height, frameRate } = job
  if (!fitsFormat(job) || width * height > 8192 * 8192 || frameRate > 240) return false
  const encoding = encodingOf(job)
  const encoder = encoding === "Mp4" ? ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast"] : KINDS[encoding]
  const form = FORMS[FILE_ENCODINGS[encoding].form].name
  const source = "nullsrc=size=" + width + "x" + height + ":rate=" + frameRate + ",format=" + form
  const args = ["-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", ...encoder, "-f", "null", "-"]
  try {
    await runProgram({ file: tools.ffmpeg, folder: tools.folder, args }, signal)
    return true
  } catch (error) {
    if (error instanceof ProgramFailed) return false
    throw error
  }
}
