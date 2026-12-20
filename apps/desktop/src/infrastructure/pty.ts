import { windowsShell } from "@workbench/agents"
import { spawn, type IPty } from "node-pty"

import type { StartProgram, TerminalCommand, TerminalProgram } from "../application/terminals.ts"
import { memberShell, shellQuoted } from "./shell-environment.ts"

/** How long a program may take to finish after its terminal closed. */
const CLOSING_MS = 2000

export const startProgram: StartProgram = (command, { columns, rows }, events) => {
  const { file, args } = inShell(command)
  const pty = spawn(file, args, {
    cols: columns,
    rows,
    cwd: command.cwd,
    env: { ...command.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    // Windows' own console host stays behind after every session, and closing it starts a second copy of this program.
    useConptyDll: true,
  })
  let ended = false
  let closing: NodeJS.Timeout | undefined
  pty.onData(events.output)
  pty.onExit(({ exitCode }) => {
    ended = true
    clearTimeout(closing)
    events.ended(exitCode)
  })
  const program: TerminalProgram = {
    write: data => pty.write(data),
    resize: size => {
      if (ended || closing) return
      try {
        pty.resize(size.columns, size.rows)
      } catch (error) {
        // The end is reported only after the last output, and a program that is gone has no size.
        if (isRunning(pty.pid)) throw error
      }
    },
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    stop: () => {
      if (ended || closing) return
      closing = setTimeout(() => close(pty, "SIGKILL"), CLOSING_MS)
      // A paused terminal would never report its end.
      pty.resume()
      close(pty, "SIGHUP")
    },
  }
  return program
}

/** The agent replaces the shell that started it, so the terminal ends together with the agent. */
function inShell(command: TerminalCommand): { file: string, args: string | string[] } {
  if (process.platform === "win32") return windowsShell(command)
  return { file: memberShell(), args: ["-c", `exec ${[command.file, ...command.args].map(shellQuoted).join(" ")}`] }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Ends what is attached to the terminal, like closing any terminal does. A program the agent detached from it stays,
 * because it may be an update of the agent, and half an update leaves the member without the command.
 * Windows ends everything attached to a closed console by itself. Closing it twice would crash this program.
 */
function close(pty: IPty, signal: "SIGHUP" | "SIGKILL"): void {
  if (process.platform === "win32") {
    if (signal === "SIGHUP") pty.kill()
    return
  }
  try {
    process.kill(-pty.pid, signal)
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
}
