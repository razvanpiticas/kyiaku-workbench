import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import { findExecutable } from "@workbench/agents"
import { AGENT_COMMAND, type Shell } from "@workbench/contracts"
import { readVariable, run, type Environment } from "@workbench/programs"

import type { Shells } from "../application/sessions.ts"
import type { TerminalCommand } from "../application/terminals.ts"
import { memberShell } from "./shell-environment.ts"

/** Where Windows lists the Linux systems inside it. Reading it starts none of them. */
const LINUX_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss"
const LINUX_NAME = /^\s+DistributionName\s+REG_SZ\s+(.+?)\s*$/gm
/** Docker keeps its own systems there, which have nothing for a member. */
const NOT_FOR_MEMBERS = /^docker-desktop/
const REGISTRY_MS = 5000

/** Names the terminal that Workbench itself may have been started from. An agent would take this one for that. */
const OTHER_TERMINAL = ["TERM_PROGRAM", "TERM_PROGRAM_VERSION", "WT_SESSION", "WT_PROFILE_ID"]

/** The agent that a shell's own script starts once. */
const START_VARIABLE = "WORKBENCH_START"

interface Start {
  readonly env: Environment
  /** The folder with Workbench's own claude and codex, which have to come first on the PATH of the finished shell. */
  readonly commands: string
  /** Scripts of Workbench that a shell reads after the member's own. */
  readonly scripts: string
  readonly agent: string | undefined
}

interface KnownShell extends Shell {
  start(start: Start): { readonly file: string, readonly args: readonly string[] | string, readonly env?: Environment }
}

/** Knows how to open each shell the way any terminal does, with the member's own profile. */
export class MemberShells implements Shells {
  readonly all: readonly Shell[]
  readonly #known: readonly KnownShell[]
  readonly #env: Environment
  readonly #launcher: string

  private constructor(known: readonly KnownShell[], env: Environment, launcher: string) {
    this.#known = known
    this.#env = env
    this.#launcher = launcher
    this.all = known.map(({ id, label, connects }) => ({ id, label, connects }))
  }

  /** `launcher` is the folder that the build put Workbench's commands and scripts into. */
  static async find(launcher: string, cwd: string): Promise<MemberShells> {
    const { env } = process
    return new MemberShells(process.platform === "win32" ? await windowsShells(env, cwd) : await unixShells(), env, launcher)
  }

  command(shell: Shell, { folder, variables, agent }: Parameters<Shells["command"]>[1]): TerminalCommand {
    const known = this.#known.find(({ id }) => id === shell.id)
    if (!known) throw new Error(`Unknown shell ${shell.id}`)
    const own = Object.fromEntries(Object.entries(this.#env).filter(([name]) => !OTHER_TERMINAL.includes(name)))
    if (!known.connects) return { ...known.start({ env: own, commands: "", scripts: "", agent: undefined }), env: own, cwd: folder }
    const commands = join(this.#launcher, "commands")
    const path = Object.keys(own).find(name => name.toUpperCase() === "PATH") ?? "PATH"
    const start = agent && AGENT_COMMAND[agent]
    const env = {
      ...own, ...variables, [path]: [commands, own[path]].filter(Boolean).join(process.platform === "win32" ? ";" : ":"),
      ...(start && { [START_VARIABLE]: start }),
    }
    const { env: more, ...command } = known.start({ env, commands, scripts: join(this.#launcher, "shells"), agent: start })
    return { ...command, env: { ...env, ...more }, cwd: folder }
  }
}

async function windowsShells(env: Environment, cwd: string): Promise<KnownShell[]> {
  const system = join(readVariable(env, "SystemRoot") ?? "C:\\Windows", "System32")
  const [pwsh, git, linux] = await Promise.all([
    findExecutable("pwsh", env, [join(readVariable(env, "ProgramFiles") ?? "", "PowerShell", "7")]),
    findExecutable("git", env, []),
    linuxSystems(env, cwd, system),
  ])
  const bash = [
    ...git === undefined ? [] : [join(dirname(dirname(git)), "bin", "bash.exe")],
    join(readVariable(env, "ProgramFiles") ?? "", "Git", "bin", "bash.exe"),
    join(readVariable(env, "LOCALAPPDATA") ?? "", "Programs", "Git", "bin", "bash.exe"),
  ].find(file => existsSync(file))
  return [
    ...pwsh === undefined ? [] : [powerShell("pwsh", "PowerShell 7", pwsh)],
    powerShell("powershell", pwsh === undefined ? "PowerShell" : "Windows PowerShell", join(system, "WindowsPowerShell", "v1.0", "powershell.exe")),
    { id: "cmd", label: "Command Prompt", connects: true, start: ({ env, agent }) => ({ file: readVariable(env, "ComSpec") ?? join(system, "cmd.exe"), args: agent === undefined ? "" : `/k ${agent}` }) },
    ...bash === undefined ? [] : [bashShell("git-bash", "Git Bash", bash, true)],
    ...linux.map((name): KnownShell => ({
      id: `wsl:${name}`, label: `${name} (WSL)`, connects: false, start: () => ({ file: join(system, "wsl.exe"), args: ["-d", name] }),
    })),
  ]
}

/** The member's own profile may put other folders first, so this comes after it. */
function powerShell(id: string, label: string, file: string): KnownShell {
  return {
    id, label, connects: true,
    start: ({ commands, agent }) => {
      const first = `$env:PATH = '${commands.replaceAll("'", "''")};' + $env:PATH; Remove-Item env:${START_VARIABLE} -ErrorAction Ignore`
      return { file, args: `-NoExit -Command "${[first, ...agent === undefined ? [] : [agent]].join("; ")}"` }
    },
  }
}

/** bash reads either Workbench's script or the member's own files, so the script reads those. */
function bashShell(id: string, label: string, file: string, login: boolean): KnownShell {
  return {
    id, label, connects: true,
    start: ({ scripts }) => ({
      file, args: ["--rcfile", join(scripts, "bashrc").replaceAll("\\", "/"), "-i"], ...(login && { env: { WORKBENCH_LOGIN: "1" } }),
    }),
  }
}

async function linuxSystems(env: Environment, cwd: string, system: string): Promise<string[]> {
  try {
    const { stdout } = await run({ file: join(system, "reg.exe"), args: ["query", LINUX_KEY, "/s", "/v", "DistributionName"], env, cwd }, AbortSignal.timeout(REGISTRY_MS))
    return [...stdout.matchAll(LINUX_NAME)].flatMap(([, name]) => name === undefined || NOT_FOR_MEMBERS.test(name) ? [] : [name])
  } catch {
    // A computer without one, or one that keeps the list from the member, has none to offer.
    return []
  }
}

/** The member's login shell first, and then whatever the system lists as one. */
async function unixShells(): Promise<KnownShell[]> {
  const listed = await readFile("/etc/shells", "utf8").catch(() => "")
  const files = [memberShell(), ...listed.split("\n").filter(line => line.startsWith("/"))].filter(file => existsSync(file))
  const named = new Map(files.toReversed().map(file => [basename(file), file]))
  const own = basename(memberShell())
  return [...new Set([own, ...[...named.keys()].toSorted()])].flatMap(name => {
    const file = name === own ? memberShell() : named.get(name)
    return file === undefined ? [] : [unixShell(name, file)]
  })
}

function unixShell(name: string, file: string): KnownShell {
  // A terminal on macOS opens a login shell, and one on Linux doesn't.
  const login = process.platform === "darwin"
  const shell = { id: name, label: name, connects: true }
  switch (name) {
    case "bash":
      return bashShell(name, name, file, login)
    case "zsh":
      return { ...shell, start: ({ env, scripts }) => ({ file, args: login ? ["-l", "-i"] : ["-i"], env: { WORKBENCH_ZDOTDIR: readVariable(env, "ZDOTDIR") ?? readVariable(env, "HOME"), ZDOTDIR: join(scripts, "zsh") } }) }
    case "fish":
      return { ...shell, start: ({ scripts }) => ({ file, args: [...login ? ["-l"] : [], "-i", "-C", `source '${join(scripts, "config.fish")}'`] }) }
    case "sh":
    case "dash":
    case "ksh":
    case "mksh":
      return { ...shell, start: ({ env, scripts }) => ({ file, args: ["-i"], env: { WORKBENCH_ENV: readVariable(env, "ENV") ?? "", ENV: join(scripts, "env.sh") } }) }
    default:
      // Its own files may put other folders first. The agent is then the one they name.
      return { ...shell, start: ({ agent }) => ({ file, args: agent === undefined ? ["-i"] : ["-i", "-c", `${agent}; exec ${file} -i`] }) }
  }
}
