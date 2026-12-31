import type { LinkValue } from "@workbench/contracts"
import type { WebContents } from "electron"
import { z } from "zod"

import type { ScenePaths } from "../../application/editor/scene-files.ts"

const script = z.object({ scriptId: z.string(), url: z.string() })
const paused = z.object({ callFrames: z.array(z.object({ location: z.object({ scriptId: z.string(), lineNumber: z.int().nonnegative() }) })) })
const WAIT_MS = 1_000

type Where = LinkValue<"scenes.where">

/** Attach before handing the port to the page. A loop can be paused but can't start a new debugging session. */
export async function inspectScene(contents: WebContents, root: string, paths: ScenePaths): Promise<() => Promise<Where>> {
  const inspect = contents.debugger
  const names = new Map<string, string>()
  let waiting: PromiseWithResolvers<Where> | undefined
  const resume = () => {
    if (!contents.isDestroyed() && inspect.isAttached()) void inspect.sendCommand("Debugger.resume").catch(() => undefined)
  }
  const heard = (_event: unknown, method: string, parameters: unknown) => {
    if (method === "Debugger.scriptParsed") {
      const parsed = script.safeParse(parameters)
      if (!parsed.success || !parsed.data.url.startsWith(root)) return
      try {
        const path = decodeURIComponent(new URL(parsed.data.url).pathname.slice(1))
        if (paths.has(path)) names.set(parsed.data.scriptId, path)
      } catch {
        // A sourceURL supplied by a script may not even be an address.
      }
    } else if (method === "Debugger.paused") {
      // A stray debugger statement in the code of the scene must never hold up a picture.
      resume()
      if (!waiting) return
      const frames = paused.safeParse(parameters)
      for (const { location: { scriptId, lineNumber } } of frames.data?.callFrames ?? []) {
        const path = names.get(scriptId)
        if (path) return waiting.resolve({ path, line: lineNumber + 1 })
      }
      waiting.resolve(null)
    }
  }
  inspect.attach()
  inspect.on("message", heard)
  inspect.once("detach", () => {
    inspect.off("message", heard)
    waiting?.resolve(null)
  })
  try {
    await inspect.sendCommand("Debugger.enable")
  } catch (error) {
    if (!contents.isDestroyed() && inspect.isAttached()) inspect.detach()
    throw error
  }
  return async () => {
    if (contents.isDestroyed() || !inspect.isAttached()) return null
    if (waiting) return waiting.promise
    const request = Promise.withResolvers<Where>()
    waiting = request
    // Nothing to pause in an idle document. The next instruction, if there is one, resumes at once.
    const late = setTimeout(() => request.resolve(null), WAIT_MS)
    try {
      void inspect.sendCommand("Debugger.pause").catch(() => request.resolve(null))
      return await request.promise
    } finally {
      clearTimeout(late)
      waiting = undefined
    }
  }
}
