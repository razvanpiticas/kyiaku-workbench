import { execFile } from "node:child_process"
import { access, mkdir, readFile, rename, rm, stat, truncate, writeFile } from "node:fs/promises"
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
  /** What the program wrote before it began anew with other settings, into the same file. */
  readonly before?: readonly string[]
  /** Set for a file whose program crashed while it was writing. */
  readonly isCutOff?: boolean
  /** How far a player has to turn the picture, in degrees against the clock. */
  readonly turn?: number
  /** Set for a picture that a phone took on its side. A viewer turns it by the clock, because the file says so. */
  readonly isMarkedTurned?: boolean
}

const colourIn = (range: "tv" | "pc") => `scale=out_color_matrix=bt709:out_range=${range},format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=${range}`
const NORMAL_COLOUR = colourIn("tv")

/**
 * A moving picture with a running clock and the picture's number. The square in its lower right corner is black, and white
 * for the first tenth of every second, while the sound beeps.
 *
 * @param moment What the square and the beeps go by, when that isn't the file's own time.
 */
function picture(size: string, rate: string, seconds = LENGTH_S, after: readonly string[] = [NORMAL_COLOUR], moment = "t"): string[] {
  const square = "drawbox=x=iw*3/4:y=ih*3/4:w=iw/4:h=ih/4:t=fill"
  const filters = [`testsrc2=size=${size}:rate=${rate}:duration=${seconds}`, `${square}:color=black`, `${square}:color=white:enable='lt(mod(${moment},1),0.0999)'`, ...after]
  return ["-f", "lavfi", "-i", filters.join(",")]
}

function beeps(seconds = LENGTH_S): string[] {
  return ["-f", "lavfi", "-i", `aevalsrc='if(lt(mod(t,1),0.1),0.5*sin(2*PI*1000*t),0)':sample_rate=48000:duration=${seconds}`]
}

const MUSIC = ["-f", "lavfi", "-i", `aevalsrc='0.1*sin(2*PI*220*t)+0.1*sin(2*PI*277*t)+0.1*sin(2*PI*330*t)':sample_rate=48000:duration=${LENGTH_S}`]
const H264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
const AAC = ["-c:a", "aac", "-b:a", "160k"]
/** The same with a whole picture so often and nowhere else, and with settings of x264's own. */
const h264Every = (pictures: number, ...settings: readonly string[]) => [...H264, "-g", String(pictures), "-x264-params", ["scenecut=0", ...settings].join(":")]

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
  // The rest can be copied into a film only in part, or not at all.
  "whole-every-10-s.mkv": { args: [...picture("1280x720", "30", 2 * LENGTH_S), ...beeps(2 * LENGTH_S), ...h264Every(300), ...AAC] },
  /** Only its first whole picture can be begun with: before each of the others stand pictures that are decoded after it. */
  "open-groups.mp4": { args: [...picture("1280x720", "30"), ...beeps(), ...h264Every(60, "open-gop=1"), ...AAC] },
  /** A simple profile, and every picture in four slices. */
  "phone.mp4": { args: [...picture("1280x720", "30"), ...beeps(), ...h264Every(30, "slices=4"), "-profile:v", "baseline", ...AAC] },
  "looks-far-ahead.mp4": { args: [...picture("1280x720", "30"), ...beeps(), ...h264Every(60, "bframes=8", "b-adapt=0", "b-pyramid=normal", "ref=16"), ...AAC] },
  "full-range.mp4": { args: [...picture("1280x720", "30", LENGTH_S, [colourIn("pc")]), ...beeps(), ...h264Every(60), ...AAC] },
  /** Its first picture stands at one second, as in a recording that was cut out of a longer one. */
  "begins-late.mkv": { args: [...picture("1280x720", "30"), ...beeps(), ...h264Every(60), ...AAC, "-output_ts_offset", "1"] },
  "changed-midway.mkv": {
    before: [...picture("1280x720", "30"), ...beeps(), ...h264Every(60, "cabac=0"), ...AAC],
    args: [...picture("1280x720", "30"), ...beeps(), ...h264Every(60, "ref=4"), ...AAC],
  },
} satisfies Record<string, Recording>

export type RecordingName = keyof typeof RECORDINGS

/** How the camera of the pair below differs from the recording. */
export const CAMERA = { startsEarlierS: 1.84, clockPpm: 60 }
const PAIR_S = 31 * 60
/** The camera goes on for a little after the recording has ended. */
const CAMERA_S = PAIR_S + 5
/** Sound that was read at this rate and is played at the other lasts as much longer as the camera's clock is faster. */
const CLOCK = { playedAt: 50_000, readAt: 50_000 * (1 + CAMERA.clockPpm / 1_000_000) }
/** What the recording's clock says at a moment of the camera file. */
const ON_THE_RECORDING = `(t/${1 + CAMERA.clockPpm / 1_000_000}-${CAMERA.startsEarlierS})`
const SMALL_H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "40"]

/** What is heard in the room from the camera's start on: something like speech, never the same twice and softer than the beeps, which fall on the recording's whole seconds. */
const ROOM = [
  "anoisesrc=color=pink:seed=1:amplitude=0.12:sample_rate=48000,highpass=f=150[voice]",
  "anoisesrc=color=white:seed=2:amplitude=1:sample_rate=1000,lowpass=f=4,aeval='min(1,max(0,val(0)*8))',aresample=48000[syllables]",
  `aevalsrc='if(lt(mod(t-${CAMERA.startsEarlierS},1),0.1),0.5*sin(2*PI*1000*(t-${CAMERA.startsEarlierS})),0)':sample_rate=48000[beeps]`,
  `[voice][syllables]amultiply[speech];[speech][beeps]amix=normalize=0,atrim=duration=${CAMERA_S}[room]`,
].join(";")
/** Another microphone: far away and muffled, with an echo and a noise of its own, by the camera's clock. */
const CAMERA_SOUND = [
  "[room]lowpass=f=2000,aecho=0.8:0.7:40|90:0.4|0.25,volume=0.7[far]",
  "anoisesrc=color=pink:seed=3:amplitude=0.01:sample_rate=48000[noise]",
  `[far][noise]amix=normalize=0:duration=first,aresample=${CLOCK.readAt},asetrate=${CLOCK.playedAt},aresample=48000[heard]`,
].join(";")

/** A long recording and its camera file, for lining up. They take minutes to make, so only what needs them asks for them. */
const CAMERA_PAIR = {
  "long-screen.mp4": { args: [
    ...picture("1280x720", "30", PAIR_S), "-filter_complex", `${ROOM};[room]atrim=start=${CAMERA.startsEarlierS}:duration=${PAIR_S},asetpts=PTS-STARTPTS[heard]`,
    "-map", "0:v", "-map", "[heard]", ...SMALL_H264, ...AAC,
  ] },
  "long-camera.mp4": { args: [
    ...picture("640x360", "30", CAMERA_S, [NORMAL_COLOUR], ON_THE_RECORDING), "-filter_complex", `${ROOM};${CAMERA_SOUND}`,
    "-map", "0:v", "-map", "[heard]", ...SMALL_H264, ...AAC,
  ] },
} satisfies Record<string, Recording>

/** Somebody speaks for a minute, with "um"s, pauses and a sentence said twice. */
const SAMPLE = join(import.meta.dirname, "..", "..", "packaging", "video-tools", "sample.mp4")
/** Noise like that of a fan, at -45 dB. */
const FAN = ["-f", "lavfi", "-i", "anoisesrc=color=pink:seed=4:amplitude=0.0291:sample_rate=48000"]
/** A minute with a beat, and with another tune on each side. */
const SONG = ["-f", "lavfi", "-i", `aevalsrc='${[330, 440].map(hz => `0.3*sin(2*PI*220*t)*exp(-3*mod(t,0.5))+0.15*sin(2*PI*(${hz}+55*mod(floor(t/2),3))*t)`).join("|")}':sample_rate=44100:duration=60`]
const BELL = ["-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*880*t)*exp(-4*t)+0.25*sin(2*PI*2217*t)*exp(-7*t)':sample_rate=48000:duration=1.5"]
const still = (size: string, ...after: readonly string[]) => ["-f", "lavfi", "-i", [`testsrc2=size=${size}:rate=1:duration=1`, ...after].join(",")]
/** Nothing at the left edge, whole from the middle on. */
const SEE_THROUGH = "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='min(255,510*X/W)'"

/** What a film gets beside its recordings: a voice to clean, music, a short sound and pictures. The cut-off pictures must be refused. */
const FILM_FILES = {
  "voice-with-fan.mp4": { args: ["-i", SAMPLE, ...FAN, "-filter_complex", "[0:a:0][1:a]amix=normalize=0:duration=first[heard]", "-map", "0:v:0", "-map", "[heard]", "-c:v", "copy", ...AAC] },
  /** With the picture of its album, as shops sell it. */
  "song.mp3": { args: [...SONG, ...still("600x600"), "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-b:a", "192k", "-c:v", "mjpeg", "-disposition:v", "attached_pic"] },
  "song.wav": { args: SONG },
  "song.m4a": { args: [...SONG, ...AAC] },
  "song-lossless.m4a": { args: [...SONG, "-c:a", "alac"] },
  "song.ogg": { args: [...SONG, "-c:a", "libvorbis"] },
  "song.flac": { args: SONG },
  "bell.wav": { args: BELL },
  "see-through.png": { args: still("800x600", SEE_THROUGH) },
  "turned.jpg": { args: still("600x800", "transpose=cclock"), isMarkedTurned: true },
  "large.jpg": { args: still("8000x6000") },
  "picture.webp": { args: still("1200x800") },
  "cut-off.png": { args: still("800x600"), isCutOff: true },
  "cut-off.jpg": { args: still("800x600"), isCutOff: true },
  "cut-off.webp": { args: still("800x600"), isCutOff: true },
} satisfies Record<string, Recording>

export type FilmFileName = keyof typeof FILM_FILES

/** Makes the recordings that aren't there yet, with the ffmpeg that is named, and answers their paths. */
export function makeRecordings(ffmpeg: string, folder = RECORDINGS_FOLDER): Promise<Record<RecordingName, string>> {
  return makeAll(RECORDINGS, ffmpeg, folder)
}

/** The same for the long recording and its camera file. */
export function makeCameraPair(ffmpeg: string, folder = RECORDINGS_FOLDER): Promise<Record<keyof typeof CAMERA_PAIR, string>> {
  return makeAll(CAMERA_PAIR, ffmpeg, folder)
}

/** The same for the files that a film gets beside its recordings. */
export function makeFilmFiles(ffmpeg: string, folder = RECORDINGS_FOLDER): Promise<Record<FilmFileName, string>> {
  return makeAll(FILM_FILES, ffmpeg, folder)
}

async function makeAll<Name extends string>(recordings: Readonly<Record<Name, Recording>>, ffmpeg: string, folder: string): Promise<Record<Name, string>> {
  await mkdir(folder, { recursive: true })
  const made = {} as Record<Name, string>
  for (const [name, recording] of Object.entries(recordings) as [Name, Recording][]) {
    made[name] = join(folder, name)
    if (await exists(made[name])) continue
    const unfinished = join(folder, `unfinished-${name}`)
    if (recording.before) await makeInTwo(ffmpeg, recording.before, recording.args, unfinished)
    else await run(ffmpeg, [...recording.args, unfinished])
    if (recording.isCutOff) await truncate(unfinished, Math.round((await stat(unfinished)).size * KEPT_SHARE))
    if (recording.isMarkedTurned) await markTurned(unfinished)
    if (recording.turn === undefined) await rename(unfinished, made[name])
    else await turn(ffmpeg, unfinished, made[name], recording.turn)
  }
  return made
}

/** Two files behind each other, with nothing encoded again. */
async function makeInTwo(ffmpeg: string, first: readonly string[], second: readonly string[], file: string): Promise<void> {
  const parts = [first, second].map((args, part) => ({ args, name: `${file}.${part}.ts` }))
  const list = `${file}.txt`
  await Promise.all(parts.map(({ args, name }) => run(ffmpeg, [...args, name])))
  await writeFile(list, parts.map(({ name }) => `file '${name.replaceAll("\\", "/")}'\n`).join(""))
  await run(ffmpeg, ["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", file])
  await Promise.all([list, ...parts.map(({ name }) => name)].map(name => rm(name)))
}

/** ffmpeg writes the turn into a file only when it copies the pictures. */
async function turn(ffmpeg: string, from: string, to: string, degrees: number): Promise<void> {
  await run(ffmpeg, ["-display_rotation:v:0", String(degrees), "-i", from, "-c", "copy", to])
  await rm(from)
}

/** ffmpeg writes no such mark into a JPEG: a list with the one entry "turn it to the right", behind the two bytes that begin the file. */
async function markTurned(file: string): Promise<void> {
  const mark = Buffer.from("ffe10022" + "457869660000" + "4d4d002a00000008" + "0001" + "011200030000000100060000" + "00000000", "hex")
  const picture = await readFile(file)
  await writeFile(file, Buffer.concat([picture.subarray(0, 2), mark, picture.subarray(2)]))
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
  for (const path of Object.values({ ...await makeRecordings(ffmpeg), ...await makeFilmFiles(ffmpeg), ...await makeCameraPair(ffmpeg) })) console.log(path)
}
