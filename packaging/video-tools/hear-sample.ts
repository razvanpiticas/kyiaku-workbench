import { writeFile } from "node:fs/promises"
import { availableParallelism } from "node:os"
import { join } from "node:path"

import type { VideoToolsParts } from "@workbench/contracts"
import { hearFile } from "@workbench/video-engine/hear-file"

/** What is in the sample on purpose. The page offers to cut exactly this, and the sentence that is said twice. */
const LONG_PAUSES = 2
const UMS = 3
const UM = /^(um|uh)\W*$/i

/**
 * Writes down what is said in the sample, with the finished tools themselves, so its words and suggested cuts are there as
 * soon as somebody opens it. This also proves that the speech program and its model work here.
 *
 * @param tools The folder of the tools.
 */
export async function hearSample(tools: string, { sample }: VideoToolsParts, work: string, signal: AbortSignal): Promise<void> {
  const { heard, levels } = await hearFile(join(tools, sample.file), tools, { work, threads: Math.max(1, Math.floor(availableParallelism() / 2)) }, signal)
  const words = heard.flatMap(part => part.words.map(({ text }) => text))
  const found = { pauses: heard.flatMap(part => part.pauses).length, ums: words.filter(text => UM.test(text)).length }
  if (found.pauses !== LONG_PAUSES || found.ums !== UMS) throw new Error(`The sample has ${LONG_PAUSES} long pauses and ${UMS} ums. The tools heard ${found.pauses} and ${found.ums} in: ${words.join(" ")}`)
  await writeFile(join(tools, sample.heard), JSON.stringify(heard))
  await writeFile(join(tools, sample.levels), levels)
}
