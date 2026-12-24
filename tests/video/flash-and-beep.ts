import { spawn } from "node:child_process"

const RATE = 48_000
const SAMPLE_BYTES = 2
/** The square in the corner of every made recording, a few of its points for each picture. */
const SQUARE = { side: 8, fromEdge: 40 }
const WHITE = 128
/** A tenth of full loudness. */
const LOUD = 3_276
/** A beep lasts a tenth of a second, so what comes this soon after one belongs to it. */
const ONE_BEEP_S = 0.3

export interface Marks {
  /** When the corner turns white, in seconds of the film. */
  readonly flashes: readonly number[]
  readonly beeps: readonly number[]
  readonly pictures: number
}

/** Finds the flashes and beeps of a film that was made from the made recordings, as a player would show and play them. */
export async function marksOf(ffmpeg: string, film: string, picturesPerSecond: number): Promise<Marks> {
  const { side, fromEdge } = SQUARE
  const [corners, sound] = await Promise.all([
    output(ffmpeg, ["-i", film, "-map", "0:v:0", "-vf", `crop=${side}:${side}:iw-${fromEdge}:ih-${fromEdge},format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]),
    output(ffmpeg, ["-i", film, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"]),
  ])
  const whites = Array.from({ length: corners.length / side ** 2 }, (_, picture) => (corners[picture * side ** 2 + side ** 2 / 2] ?? 0) > WHITE)
  const beeps: number[] = []
  let lastLoud = -Infinity
  for (let sample = 0; sample < sound.length / SAMPLE_BYTES; sample += 1) {
    if (Math.abs(sound.readInt16LE(sample * SAMPLE_BYTES)) < LOUD) continue
    if (sample - lastLoud > ONE_BEEP_S * RATE) beeps.push(sample / RATE)
    lastLoud = sample
  }
  return { flashes: whites.flatMap((isWhite, picture) => isWhite && !whites[picture - 1] ? [picture / picturesPerSecond] : []), beeps, pictures: whites.length }
}

async function output(ffmpeg: string, args: readonly string[]): Promise<Buffer> {
  const child = spawn(ffmpeg, ["-v", "error", ...args], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true })
  const pieces: Buffer[] = []
  for await (const piece of child.stdout as AsyncIterable<Buffer>) pieces.push(piece)
  return Buffer.concat(pieces)
}
