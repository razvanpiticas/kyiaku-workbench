import type { LineUp } from "@workbench/contracts"

import type { JobInput } from "./jobs.ts"
import { LINE_UP_RATE, lineUp } from "./line-up.ts"
import { decode, soundOutput } from "./sound-levels.ts"
import type { Tools } from "./tools.ts"

/** Finds the camera's place beside a recording by the first of the recording's sounds that the camera heard too. */
export async function lineUpFiles({ recording, camera }: JobInput<"lineUp">, tools: Tools, signal: AbortSignal): Promise<LineUp> {
  const heard = await soundOf(camera.path, camera.track, tools, signal)
  for (const track of recording.tracks) {
    const found = await lineUp({ recording: await soundOf(recording.path, track, tools, signal), camera: heard }, signal)
    if (found.isLinedUp) return found
  }
  return { isLinedUp: false }
}

/** One sound whole, where a sample's place is its time. */
async function soundOf(path: string, track: number, tools: Tools, signal: AbortSignal): Promise<Int16Array> {
  const pieces: Buffer[] = []
  const sound = { path, kind: "Recording", track } as const
  await decode(sound, soundOutput(sound, LINE_UP_RATE, ["pipe:1"]), piece => pieces.push(piece), tools, signal)
  const bytes = Uint8Array.from(Buffer.concat(pieces))
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / Int16Array.BYTES_PER_ELEMENT))
}
