import { execFile } from "node:child_process"
import { access, mkdir, rename, rm, stat, truncate } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const LENGTH_S = 12
/** Long enough for a film of a minute with cuts. */
const LONG_S = 70
/** A file that was cut off keeps this share of its bytes. */
const KEPT_SHARE = 0.6

export const RECORDINGS_FOLDER = join(import.meta.dirname, "..", "..", "artifacts", "video-recordings")

interface Recording {
  readonly args: readonly string[]
  /** Set for a file whose program crashed while it was writing. */
  readonly isCutOff?: boolean
  /** How far a player has to turn the picture, in degrees against the clock. */
  readonly turn?: number
}

const NORMAL_COLOUR = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"

/**
 * A moving picture with a running clock and the picture's number. The square in its lower right corner is black, and white
 * for the first tenth of every second, while the sound beeps.
 */
function picture(size: string, rate: string, seconds = LENGTH_S, after: readonly string[] = [NORMAL_COLOUR]): string[] {
  const square = "drawbox=x=iw*3/4:y=ih*3/4:w=iw/4:h=ih/4:t=fill"
  const filters = [`testsrc2=size=${size}:rate=${rate}:duration=${seconds}`, `${square}:color=black`, `${square}:color=white:enable='lt(mod(t,1),0.0999)'`, ...after]
  return ["-f", "lavfi", "-i", filters.join(",")]
}

function beeps(seconds = LENGTH_S): string[] {
  return ["-f", "lavfi", "-i", `aevalsrc='if(lt(mod(t,1),0.1),0.5*sin(2*PI*1000*t),0)':sample_rate=48000:duration=${seconds}`]
}

const MUSIC = ["-f", "lavfi", "-i", `aevalsrc='0.1*sin(2*PI*220*t)+0.1*sin(2*PI*277*t)+0.1*sin(2*PI*330*t)':sample_rate=48000:duration=${LENGTH_S}`]
const H264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
const AAC = ["-c:a", "aac", "-b:a", "160k"]

const HDR_COLOUR = "format=gbrp,zscale=tin=bt709:pin=bt709:rin=pc:t=smpte2084:p=bt2020:m=bt2020nc:r=tv:npl=203,format=yuv420p10le"
const HDR10 = "colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:hdr10=1:repeat-headers=1:"
  + "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400"
/** 60 pictures a second, from the fifth second on 30, from the ninth on 15. */
const CHANGING_RATE = "select='if(lt(t,4),1,if(lt(t,8),not(mod(n,2)),not(mod(n,4))))'"

/** One recording for each kind of file that a founder may add, and the files that must be refused. */
const RECORDINGS = {
  /** As a recording program writes it: Matroska, with the two sounds apart. */
  "two-sounds.mkv": { args: [
    ...picture("1920x1080", "30"), ...beeps(), ...MUSIC, "-map", "0:v", "-map", "1:a", "-map", "2:a", ...H264, ...AAC,
    "-metadata:s:a:0", "title=Microphone", "-metadata:s:a:1", "title=Computer sound",
  ] },
  "sixty-pictures.mp4": { args: [...picture("1920x1080", "60", LONG_S), ...beeps(LONG_S), ...H264, ...AAC] },
  "four-k.mp4": { args: [...picture("3840x2160", "60"), ...beeps(), ...H264, ...AAC] },
  "hevc.mov": { args: [...picture("1920x1080", "30000/1001"), ...beeps(), "-c:v", "libx265", "-preset", "veryfast", "-crf", "20", "-tag:v", "hvc1", ...AAC] },
  "vp9.webm": { args: [
    ...picture("1920x1080", "25"), ...beeps(), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-b:v", "8M", "-c:a", "libopus",
  ] },
  "av1.mp4": { args: [...picture("1920x1080", "30"), ...beeps(), "-c:v", "libsvtav1", "-preset", "10", "-crf", "25", ...AAC] },
  /** A phone held upright: the picture lies on its side in the file, and the file says how to turn it. */
  "turned.mov": { args: [...picture("1080x1920", "30", LENGTH_S, ["transpose=cclock", NORMAL_COLOUR]), ...beeps(), ...H264, ...AAC], turn: -90 },
  "changing-rate.mp4": { args: [...picture("1920x1080", "60", LENGTH_S, [CHANGING_RATE, NORMAL_COLOUR]), ...beeps(), "-fps_mode", "passthrough", ...H264, ...AAC] },
  "hdr.mov": { args: [...picture("1920x1080", "30", LENGTH_S, [HDR_COLOUR]), ...beeps(), "-c:v", "libx265", "-preset", "veryfast", "-crf", "20", "-tag:v", "hvc1", "-x265-params", HDR10, ...AAC] },
  "without-sound.mp4": { args: [...picture("1920x1080", "30"), ...H264] },
  "cut-off.mkv": { args: [...picture("1920x1080", "30"), ...beeps(), ...H264, ...AAC], isCutOff: true },
  "sound-only.mp4": { args: [...beeps(), ...AAC] },
  /** An MP4 keeps its list of pictures at its end, so a cut one can't be read at all. */
  "damaged.mp4": { args: [...picture("1920x1080", "30"), ...beeps(), ...H264, ...AAC], isCutOff: true },
} satisfies Record<string, Recording>

export type RecordingName = keyof typeof RECORDINGS

/** Makes the recordings that aren't there yet, with the ffmpeg that is named, and answers their paths. */
export async function makeRecordings(ffmpeg: string, folder = RECORDINGS_FOLDER): Promise<Record<RecordingName, string>> {
  await mkdir(folder, { recursive: true })
  const made = {} as Record<RecordingName, string>
  for (const [name, recording] of Object.entries(RECORDINGS) as [RecordingName, Recording][]) {
    made[name] = join(folder, name)
    if (await exists(made[name])) continue
    const unfinished = join(folder, `unfinished-${name}`)
    await run(ffmpeg, [...recording.args, unfinished])
    if (recording.isCutOff) await truncate(unfinished, Math.round((await stat(unfinished)).size * KEPT_SHARE))
    if (recording.turn === undefined) await rename(unfinished, made[name])
    else await turn(ffmpeg, unfinished, made[name], recording.turn)
  }
  return made
}

/** ffmpeg writes the turn into a file only when it copies the pictures. */
async function turn(ffmpeg: string, from: string, to: string, degrees: number): Promise<void> {
  await run(ffmpeg, ["-display_rotation:v:0", String(degrees), "-i", from, "-c", "copy", to])
  await rm(from)
}

async function run(ffmpeg: string, args: readonly string[]): Promise<void> {
  await promisify(execFile)(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { windowsHide: true })
}

function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false)
}

if (import.meta.main) {
  const ffmpeg = process.argv[2]
  if (ffmpeg === undefined) throw new Error("Name the ffmpeg to use: node tests/video/make-recordings.ts <ffmpeg>")
  for (const path of Object.values(await makeRecordings(ffmpeg))) console.log(path)
}
