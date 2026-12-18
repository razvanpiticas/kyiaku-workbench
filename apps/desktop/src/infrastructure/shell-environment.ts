import { randomUUID } from "node:crypto"
import { userInfo } from "node:os"
import { basename } from "node:path"

import { run, SetupFailure, type Environment } from "@workbench/agents"

/** The variables an agent's location and profile depend on. */
const READ = ["PATH", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CODEX_INSTALL_DIR"] as const

/**
 * Reads the environment the member's own shell would give an agent. A desktop program on macOS and Linux
 * starts without the shell's profile, so the shell is asked. Windows gives every program the same variables.
 * Shells differ in their login option and in how they treat unset variables. All of them take a leading dash in
 * their own name for a login, and start /bin/sh, which then holds exactly what an agent would.
 */
export async function shellEnvironment(cwd: string, signal: AbortSignal): Promise<Environment> {
  if (process.platform === "win32") return process.env
  const shell = process.env["SHELL"] || userInfo().shell || "/bin/sh"
  const marker = randomUUID()
  const format = READ.map(() => `\\n${marker}%s`).join("")
  const script = `/bin/sh -c 'printf "${format}\\n" ${READ.map(name => `"$${name}"`).join(" ")}'`
  const command = { file: shell, argv0: `-${basename(shell)}`, args: ["-ic", script], env: process.env, cwd }
  const { stdout } = await run(command, signal).catch(() => {
    signal.throwIfAborted()
    throw unreadable(shell)
  })
  const values = stdout.split("\n").filter(line => line.startsWith(marker)).map(line => line.slice(marker.length))
  if (values.length !== READ.length) throw unreadable(shell)
  const read = READ.flatMap((name, index) => values[index] ? [[name, values[index]]] : [])
  return { ...process.env, ...Object.fromEntries(read) }
}

function unreadable(shell: string): SetupFailure {
  return new SetupFailure("invalid", `Workbench couldn't read the settings of your shell (${shell}). Check that it starts in a terminal, then try again.`, "retry")
}
