import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { cutOutPerson } from "../src/person.ts"
import { runProgram } from "../src/run-program.ts"
import { readTools } from "../src/tools.ts"

/**
 * Repeats the ten excerpts and three stills described in the person-cutting walkthrough.
 * The pictures come from the tester's folder and never leave the computer.
 *
 *     node packages/video-engine/measure/person.ts artifacts/person-sources
 */
const folder = process.argv[2]
if (!folder) throw new Error("Name the folder with the licensed test media.")
const root = join(import.meta.dirname, "..", "..", "..", "artifacts")
const tools = await readTools(join(root, "video-tools", "video-tools"))
const models = join(root, "person-tools", "person-tools")
const signal = new AbortController().signal
const WIDTH = 854
const HEIGHT = 480
const FRAME = WIDTH * HEIGHT
const FRAMES = 26
const FRAME_RATE = 25
const CHANGE = 0.1 * 255
const PHOTOS = [1, 4, 8]

/** Boxes marked in a 192 x 108 contact sheet, inside the cheeks and forehead throughout the excerpt. */
const FACES = [
  [94, 34, 106, 51], [92, 31, 104, 48], [104, 34, 118, 51], [84, 34, 98, 51], [96, 36, 110, 56],
  [98, 34, 111, 51], [94, 36, 108, 52], [100, 39, 113, 54], [90, 37, 105, 53], [93, 34, 107, 51],
] as const
const x = (n: number) => Math.round(n * WIDTH / 192)
const y = (n: number) => Math.round(n * HEIGHT / 108)

async function decoded(file: string, alpha: boolean, photo: boolean): Promise<Buffer> {
  const format = alpha ? "rgba" : "rgb24"
  const useAlpha = alpha && !photo ? ["-c:v", "libvpx-vp9"] : []
  const args = ["-v", "error", ...useAlpha, "-i", file, "-frames:v", String(FRAMES + 1), "-pix_fmt", format, "-f", "rawvideo", "pipe:1"]
  const { output } = await runProgram({ file: tools.ffmpeg, args, folder: tools.folder }, signal)
  const expected = FRAME * (photo ? 1 : FRAMES) * (alpha ? 4 : 3)
  if (output.length !== expected) throw new Error("Expected 854 by 480 and one still or 26 pictures in " + file)
  return output
}

/** All three source channels in the surrounding five by five square stayed within two of 255. */
function still(source: Buffer, at: number): boolean {
  for (let row = -2; row <= 2; row++) {
    for (let colour = -6; colour < 9; colour++) {
      const index = (at + row * WIDTH) * 3 + colour
      if (Math.abs(source.readUInt8(index) - source.readUInt8(index - FRAME * 3)) > 2) return false
    }
  }
  return true
}

function measure(source: Buffer, cut: Buffer, face: (typeof FACES)[number]) {
  const [left, top, right, bottom] = face
  let faceMinimum = 255
  let jumps = 0
  let worstJump = 0
  let fewestSteps = 10
  const frames = cut.length / (FRAME * 4)
  for (let frame = 0; frame < frames; frame++) {
    const steps = new Set<number>()
    for (let row = 0; row < HEIGHT; row++) {
      for (let col = 0; col < WIDTH; col++) {
        const at = frame * FRAME + row * WIDTH + col
        const alpha = cut.readUInt8(at * 4 + 3)
        if (row >= y(top) && row < y(bottom) && col >= x(left) && col < x(right)) faceMinimum = Math.min(faceMinimum, alpha)
        if (row < y(top - 4) && col >= x(left - 28) && col < x(right + 28) && alpha >= 13 && alpha <= 242) steps.add(Math.floor(alpha / 26))
        if (frame === 0 || row < 2 || row >= HEIGHT - 2 || col < 2 || col >= WIDTH - 2) continue
        const jump = Math.abs(cut.readUInt8((at - FRAME) * 4 + 3) - alpha)
        if (jump > CHANGE && still(source, at)) {
          jumps++
          worstJump = Math.max(worstJump, jump)
        }
      }
    }
    fewestSteps = Math.min(fewestSteps, steps.size)
  }
  return { frames, faceMinimum, jumps, worstJump, fewestSteps }
}

const work = await mkdtemp(join(tmpdir(), "workbench-person-"))
let refused = false
try {
  for (const [index, face] of FACES.entries()) {
    for (const photo of PHOTOS.includes(index) ? [false, true] : [false]) {
      const name = photo ? "photo-" + index + ".png" : "clip-" + index + ".webm"
      const path = resolve(folder, name)
      const file = join(work, name)
      const photograph = photo ? join(root, "person-tools", "photo.onnx") : null
      const started = Date.now()
      await cutOutPerson({
        models, photograph, path, file, isHdr: false, useCpu: false,
        lengthMs: photo ? 0 : FRAMES * 1000 / FRAME_RATE, frameRate: photo ? 1 : FRAME_RATE,
      }, tools, signal, () => undefined)
      const elapsedMs = Date.now() - started
      const report = measure(await decoded(path, false, photo), await decoded(file, true, photo), face)
      refused ||= report.jumps > 0 || report.faceMinimum < 128 || report.fewestSteps < 2
      console.log(JSON.stringify({ name, elapsedMs, ...report }))
    }
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
if (refused) throw new Error("A face, the soft edges or a still part failed its check.")
