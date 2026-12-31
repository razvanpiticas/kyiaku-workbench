import type { CallToolResult, ProgressToken, ServerContext } from "@modelcontextprotocol/server"

const INTERVAL_MS = 15_000
type Notify = ServerContext["mcpReq"]["notify"]
type Arguments = Readonly<Record<string, unknown>>
interface VideoTool {
  run(args: Arguments, signal: AbortSignal): Promise<CallToolResult>
}

/** Leave the normal dispatch path alone for all other tools and callers without a token. */
export function videoProgress(video: VideoTool | undefined, args: Arguments, signal: AbortSignal, token: ProgressToken | undefined, notify: Notify): Promise<CallToolResult> | undefined {
  if (!video || token === undefined) return
  return timed(video.run(args, signal), signal, token, notify)
}

/** Elapsed seconds are measurable even while another process draws, transcribes or waits for a page. A total would be a guess. */
async function timed(answer: Promise<CallToolResult>, signal: AbortSignal, progressToken: ProgressToken, notify: Notify): Promise<CallToolResult> {
  const started = performance.now()
  const timer = setInterval(() => {
    if (signal.aborted) return
    const progress = Math.floor((performance.now() - started) / 1000)
    const message = "Workbench has been working on the video for " + progress + " seconds."
    // Losing the connection cannot turn a successful change into a refusal that somebody might retry.
    void notify({ method: "notifications/progress", params: { progressToken, progress, message } }).catch(() => clearInterval(timer))
  }, INTERVAL_MS)
  try {
    return await answer
  } finally {
    clearInterval(timer)
  }
}
