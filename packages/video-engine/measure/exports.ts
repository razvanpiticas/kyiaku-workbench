import { spawn } from "node:child_process"
import { cpus } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"

import { z } from "zod"

import { readTools } from "../src/tools.ts"
import { MEASURED_FILM, testProjects, testRecording } from "./test-projects.ts"

/**
 * Says how long the finished files of three made projects of 20 minutes take on this computer: one with cuts only, one with
 * titles and zooms too, and that one again after a word of a title was changed and after a spoken word was cut.
 *
 *     pnpm measure:exports [--cuts 120] [--whole-picture-every 60] [--keep]
 *
 * `--cuts` is how many cuts each film has, `--whole-picture-every` after how many pictures the recording has one that needs no
 * other. `--keep` leaves the finished files in their folder.
 *
 * It works in the window of a running `pnpm dev`, signed in, with the video tools installed, on a local Benevox that is served
 * as it is published. Workbench's window has to be in front, and nothing else may keep the computer busy. What it makes in
 * Benevox is removed again. The steps in the editor are a program of Benevox's own, in a checkout beside this one or where
 * MEASURE_BENEVOX says.
 */
const { values: { cuts, "whole-picture-every": every, keep } } = parseArgs({ options: {
  "cuts": { type: "string", default: "120" }, "whole-picture-every": { type: "string", default: "60" }, "keep": { type: "boolean", default: false },
} })
const count = z.coerce.number().int().positive()
const cutCount = count.parse(cuts)
const wholePictureEvery = count.parse(every)

const ROOT = join(import.meta.dirname, "..", "..", "..")
const EDITOR_STEPS = join(process.env["MEASURE_BENEVOX"] ?? join(ROOT, "..", "benevox"), "src", "clients", "web", "scripts", "measure-exports.mjs")
const DEBUG_PORT = process.env["WORKBENCH_DEBUG_PORT"] ?? "9333"
const MS_PER_SECOND = 1000
const BYTES_PER_MB = 1_000_000
/** From then on the time left has to be true: within a fifth of what it really takes, or within 5 seconds. */
const HONEST = { afterMs: 10 * MS_PER_SECOND, share: 0.2, seconds: 5 }

const measuredSchema = z.object({
  name: z.string(),
  /** What the form had said before the press. */
  said: z.string(),
  pressedAt: z.number(),
  doneAt: z.number(),
  /** Every time left that was said meanwhile. */
  left: z.array(z.object({ at: z.number(), seconds: z.number() })),
  sizeBytes: z.number(),
  /** Null from a Workbench that keeps no finished parts. */
  madeSeconds: z.number().nullable(),
})
type Measured = z.infer<typeof measuredSchema>

const graphicsSchema = z.object({ result: z.object({ gpu: z.object({
  devices: z.array(z.object({ deviceString: z.string(), driverVersion: z.string() })),
  featureStatus: z.object({ video_encode: z.string() }),
}) }) })

const tools = await readTools(join(ROOT, "artifacts", "video-tools", "video-tools"))
const recording = await testRecording(tools, wholePictureEvery, new AbortController().signal)
console.log(`Processor ${cpus()[0]?.model.trim()}, ${cpus().length} threads. ${await videoChip()}.`)
console.log(`Films of ${MEASURED_FILM}, ${cutCount} cuts, from a recording with a whole picture every ${wholePictureEvery}.`)

const steps = spawn(process.execPath, [EDITOR_STEPS], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true })
const ended = new Promise<number | null>((resolve, reject) => steps.once("error", reject).once("close", resolve))
steps.stdin.end(JSON.stringify({ recording, keepsFiles: keep, projects: testProjects(cutCount) }))
for await (const line of createInterface({ input: steps.stdout })) console.log(inWords(measuredSchema.parse(JSON.parse(line))))
process.exitCode = await ended ?? 1

function inWords({ name, said, pressedAt, doneAt, left, sizeBytes, madeSeconds }: Measured): string {
  const judged = left.filter(({ at }) => at - pressedAt >= HONEST.afterMs).map(({ at, seconds }) => {
    const really = (doneAt - at) / MS_PER_SECOND
    const wrongBy = Math.abs(seconds - really)
    return { wrongBy, isHonest: wrongBy <= Math.max(HONEST.seconds, really * HONEST.share) }
  })
  return [
    `${name}: ${((doneAt - pressedAt) / MS_PER_SECOND).toFixed(1)} s from the press to the file`,
    ...madeSeconds === null ? [] : [`${madeSeconds} s of the picture made again`],
    `${(sizeBytes / BYTES_PER_MB).toFixed(0)} MB`,
    `the form had said "${said}"`,
    judged.length === 0
      ? "no time left was said after 10 s"
      : `the time left was wrong by ${Math.max(...judged.map(({ wrongBy }) => wrongBy)).toFixed(0)} s at most, and near enough ${(100 * judged.filter(({ isHonest }) => isHonest).length / judged.length).toFixed(0)} of 100 times`,
  ].join("; ")
}

/** The one that Chromium works on: the first that it names. */
async function videoChip(): Promise<string> {
  const { webSocketDebuggerUrl } = z.object({ webSocketDebuggerUrl: z.string() }).parse(await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json())
  const window = new WebSocket(webSocketDebuggerUrl)
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      window.onopen = () => window.send(JSON.stringify({ id: 1, method: "SystemInfo.getInfo" }))
      window.onmessage = ({ data }) => resolve(String(data))
      window.onerror = () => reject(new Error("Workbench's window takes no debugger"))
    })
    const { devices: [chip], featureStatus } = graphicsSchema.parse(JSON.parse(answer)).result.gpu
    if (!chip) throw new Error("Workbench's window names no video chip")
    return `Video chip ${chip.deviceString}, driver ${chip.driverVersion}, encoding on it ${featureStatus.video_encode}`
  } finally {
    window.close()
  }
}
