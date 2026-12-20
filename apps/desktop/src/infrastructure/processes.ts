import type { Processes } from "../application/sessions.ts"

/** Nothing tells a program about the end of a process that it didn't start. */
const LOOK_MS = 200

export const processes: Processes = {
  gone: (pid, signal) => new Promise(resolve => {
    const end = () => {
      clearInterval(looking)
      signal.removeEventListener("abort", end)
      resolve()
    }
    const looking = setInterval(() => { if (!isRunning(pid)) end() }, LOOK_MS)
    signal.addEventListener("abort", end, { once: true })
    if (signal.aborted) end()
  }),
  end: pid => {
    // Windows ends everything in a closed console by itself.
    if (process.platform === "win32" || !isRunning(pid)) return
    try {
      process.kill(pid, "SIGKILL")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
  },
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
