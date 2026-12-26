import { randomUUID } from "node:crypto"
import { release } from "node:os"
import { basename } from "node:path"

import { PARTS_VERSION } from "@workbench/video-engine"
import { app } from "electron"
import { z } from "zod"

import { safeCause } from "../safe-cause.ts"

const chipsSchema = z.object({ gpuDevice: z.array(z.object({ vendorId: z.number(), deviceId: z.number(), driverVersion: z.string().optional() })) })

let chips: Promise<string[]> | undefined

/**
 * Names everything on this computer that decides how the parts of a video come out, apart from what they show: the browser that
 * draws them, the video tools, the system, and the graphics chips with their drivers. Any other one makes other parts.
 *
 * @param toolsFolder The folder of the video tools that make them, which is called by their version.
 */
export async function partsMaker(toolsFolder: string | undefined): Promise<string> {
  chips ??= readChips().catch((error: unknown) => {
    console.error(`reading the graphics chips failed: ${safeCause(error)}`)
    // Chromium gave up on them, and videos are made all the same. Nobody can say later whether the parts fit, so they are for this start of Workbench alone.
    return [`unknown ${randomUUID()}`]
  })
  return JSON.stringify({ engine: PARTS_VERSION, browser: process.versions["chrome"], tools: toolsFolder && basename(toolsFolder), system: release(), chips: await chips })
}

/** Without which of them works now, because that changes from one moment to the next. */
async function readChips(): Promise<string[]> {
  const { gpuDevice } = chipsSchema.parse(await app.getGPUInfo("complete"))
  return gpuDevice.map(({ vendorId, deviceId, driverVersion }) => `${vendorId}:${deviceId}:${driverVersion}`).toSorted()
}
