import { SetupFailure } from "@workbench/programs"
import { z } from "zod"

import type { SignInRequest } from "../agent-adapter.ts"
import { CodexAppServer } from "./app-server.ts"
import { findCodex } from "./probe.ts"

const SIGN_IN_ORIGIN = "https://auth.openai.com"
/** Stopping the server ends the sign-in too, so a server that doesn't answer isn't waited for. */
const CANCEL_MS = 2000

const startReply = z.object({
  loginId: z.string().min(1),
  authUrl: z.url().refine(url => new URL(url).origin === SIGN_IN_ORIGIN),
})
const completedNotice = z.object({ success: z.boolean() })

/**
 * Opens OpenAI's own sign-in page. Codex keeps the credentials and replaces an earlier sign-in only on success,
 * so stopping here leaves the profile as it was.
 */
export async function signInToCodex({ host, signal }: SignInRequest): Promise<void> {
  const command = await findCodex(host, signal)
  if (!command) throw new SetupFailure("unsupported", "Install Codex before signing in.", "retry")
  await CodexAppServer.use(command, host.version, signal, async server => {
    const completed = server.notice("account/login/completed")
    // The notice rejects when the server stops, also after a cancelled sign-in that no longer waits for it.
    completed.catch(() => undefined)
    const { loginId, authUrl } = startReply.parse(await server.request("account/login/start", { type: "chatgpt" }, signal))
    const cancelled = untilAborted(signal)
    if (!signal.aborted) await host.openExternal(authUrl)
    const outcome = await Promise.race([completed, cancelled])
    if (outcome === CANCELLED) {
      await server.request("account/login/cancel", { loginId }, AbortSignal.timeout(CANCEL_MS)).catch(() => undefined)
      signal.throwIfAborted()
    }
    if (!completedNotice.parse(outcome).success) {
      throw new SetupFailure("denied", "OpenAI didn't complete the sign-in.", "signIn")
    }
  })
}

const CANCELLED = Symbol("cancelled")

function untilAborted(signal: AbortSignal): Promise<typeof CANCELLED> {
  return new Promise(resolve => {
    if (signal.aborted) resolve(CANCELLED)
    else signal.addEventListener("abort", () => resolve(CANCELLED), { once: true })
  })
}
