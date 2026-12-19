import { randomUUID } from "node:crypto"
import { userInfo } from "node:os"
import { basename } from "node:path"

import { run, SetupFailure, type Environment } from "@workbench/agents"

/** Prints every variable between two markers, because a profile may print its own text and values may hold line breaks. */
const PRINT_VARIABLES = "BEGIN { for (name in ENVIRON) printf \\\"%s%s=%s\\\", marker, name, ENVIRON[name]; printf \\\"%s\\\", marker }"

/** A login bash reads no .bashrc, but a terminal on Linux opens a bash that does. */
const READ_BASHRC = "[ -r ~/.bashrc ] && . ~/.bashrc"

export function memberShell(): string {
  return process.env["SHELL"] || userInfo().shell || "/bin/sh"
}

/**
 * Reads the environment the member's own shell would give an agent. A desktop program on macOS and Linux
 * starts without the shell's profile, so the shell is asked. Windows gives every program the same variables.
 * Shells differ in their login option and in how they treat unset variables. All of them take a leading dash in
 * their own name for a login, and start /bin/sh, which then holds exactly what an agent would.
 * A .bashrc may end bash or replace it with another shell, so bash answers once before it as well.
 */
export async function shellEnvironment(cwd: string, signal: AbortSignal): Promise<Environment> {
  if (process.platform === "win32") return process.env
  const shell = memberShell()
  const name = basename(shell)
  const login = randomUUID()
  const terminal = randomUUID()
  const script = name === "bash" ? [print(login), READ_BASHRC, print(terminal)].join("; ") : print(login)
  const command = { file: shell, argv0: `-${name}`, args: ["-ic", script], env: process.env, cwd }
  const { stdout } = await run(command, signal).catch(() => {
    signal.throwIfAborted()
    throw unreadable(shell)
  })
  const variables = [terminal, login].map(marker => stdout.split(marker).slice(1, -1)).find(({ length }) => length > 0)
  if (!variables) throw unreadable(shell)
  return Object.fromEntries(variables.map(variable => {
    const end = variable.indexOf("=")
    return [variable.slice(0, end), variable.slice(end + 1)]
  }))
}

function print(marker: string): string {
  return `/bin/sh -c 'awk -v marker=${marker} "${PRINT_VARIABLES}"'`
}

/** Writes one word so that every supported shell reads it unchanged. */
export function shellQuoted(word: string): string {
  // fish reads a backslash inside quotes as its own, and tcsh reads an exclamation mark.
  if (/[\\!\n]/.test(word)) throw new Error("Unsafe command path")
  return `'${word.replaceAll("'", "'\\''")}'`
}

function unreadable(shell: string): SetupFailure {
  return new SetupFailure("invalid", `Workbench couldn't read the settings of your shell (${shell}). Check that it starts in a terminal, then try again.`, "retry")
}
