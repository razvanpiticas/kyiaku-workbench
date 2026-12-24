import { access } from "node:fs/promises"
import { join } from "node:path"

import { run, type Command, type Environment } from "@workbench/programs"

import { findExecutable } from "./executable.ts"
import type { AgentCommand } from "./host.ts"

const MIN_PYTHON = [3, 12] as const
export const PYTHON = `Python ${MIN_PYTHON.join(".")} or later`
/** The order in which the publisher's own start script looks, then the Windows launcher. */
const PYTHON_NAMES = ["python3.14", "python3.13", "python3.12", "python3", "python", "py"]
/** Started from the skill's own folder, because the full path can hold characters a Windows command shim misreads. */
const ENGINE = "scripts/last30days.py"
const PREFLIGHT = "--preflight"
/** The options Mentat's world scanner requires of an installed engine. */
const SCANNER_OPTIONS = ["--nominate-only", "--judgments", "--finalize", "--search", "--no-browser-cookies", "--save-dir", "--plan"]
/** The version Mentat names as checked with its scanner. */
const SCANNER_CHECKED = "4.10.0"

export interface EngineState {
  readonly ready: boolean
  readonly research: string
  readonly scanner: string
}

type Runtime =
  | { readonly usable: true, readonly command: Command }
  | { readonly usable: false, readonly found: string | undefined }

/** Asks the installed engine what it can do. Neither question starts research, reads cookies or uses the network. */
export async function checkEngine(skill: string, { env, cwd }: AgentCommand, signal: AbortSignal): Promise<EngineState> {
  const python = await findPython({ env, cwd }, signal)
  if (!python.usable) {
    const missing = `Missing prerequisites: ${missingPython(python.found)}`
    return { ready: false, research: `${missing}. Install it, then choose Test.`, scanner: `${missing}.` }
  }
  const ask = (option: string) => run({ ...python.command, args: [...python.command.args, ENGINE, option], cwd: skill }, signal)
  const help = await ask("--help")
  if (help.code !== 0) return broken("The installed copy doesn't start. Reinstall it.")

  const options = new Set(help.stdout.match(/--[a-z][a-z-]*/g))
  const scanner = SCANNER_OPTIONS.every(option => options.has(option))
    ? `Compatible. Mentat checked its scanner with version ${SCANNER_CHECKED}.`
    : "Not compatible. This version lacks options that Mentat's scanner needs. Install the current version."
  // An older engine could take an option it doesn't know for a research topic.
  if (!options.has(PREFLIGHT)) return { ...broken("This version can't check itself. Install the current version."), scanner }
  const { code } = await ask(PREFLIGHT)
  return code === 0 ? { ready: true, research: "Ready", scanner } : { ...broken("Its own check failed. Ask it for “doctor” in a session."), scanner }
}

/** What is known about a copy that can't be asked. */
export function broken(reason: string): EngineState {
  return { ready: false, research: reason, scanner: "Unknown until research is ready." }
}

/** Names what an installation needs and this computer doesn't have. */
export async function missingRuntime({ env, cwd }: AgentCommand, signal: AbortSignal): Promise<string[]> {
  const python = await findPython({ env, cwd }, signal)
  const git = await findExecutable("git", env, [])
  return [...(python.usable ? [] : [missingPython(python.found)]), ...(git ? [] : ["Git"])]
}

function missingPython(found: string | undefined): string {
  return found ? `${PYTHON} (this computer has ${found})` : PYTHON
}

/** Runs each candidate, because a command called python can be an old version or only a link to a store. */
async function findPython({ env, cwd }: { env: Environment, cwd: string }, signal: AbortSignal): Promise<Runtime> {
  let found: string | undefined
  for (const name of PYTHON_NAMES) {
    const file = await findExecutable(name, env, [])
    if (file === undefined) continue
    const command = { file, args: name === "py" ? ["-3"] : [], env, cwd }
    const version = await pythonVersion(command, signal)
    if (!version) continue
    if (isSupported(version)) return { usable: true, command }
    found ??= version
  }
  return { usable: false, found }
}

async function pythonVersion(command: Command, signal: AbortSignal): Promise<string | undefined> {
  try {
    const { stdout } = await run({ ...command, args: [...command.args, "--version"] }, signal)
    return /^Python \d+\.\d+\.\d+/.exec(stdout)?.[0]
  } catch (error) {
    signal.throwIfAborted()
    // A file that can't be started is no Python. The next candidate may be one.
    if (error instanceof Error && "syscall" in error) return undefined
    throw error
  }
}

function isSupported(version: string): boolean {
  const [major = 0, minor = 0] = version.slice("Python ".length).split(".").map(Number)
  return major > MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor >= MIN_PYTHON[1])
}

/** The publisher ships the skill in its own folder or at the top of the package. */
export async function findSkill(root: string): Promise<string | undefined> {
  for (const skill of [join(root, "skills", "last30days"), root]) {
    if (await exists(join(skill, ENGINE))) return skill
  }
  return undefined
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    // Absence is the answer here, not a failure.
    return false
  }
}
