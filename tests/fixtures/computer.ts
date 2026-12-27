import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, delimiter, join } from "node:path"

export interface FakeAgent {
  readonly version: string
  readonly signedIn?: boolean
  readonly email?: string
  readonly plugins?: readonly string[]
  /** "revoked" is a permission or key the agent still holds and Treg refuses, "keyMissing" a key that Codex can't find. */
  readonly treg?: "none" | "needs-authentication" | "connected" | "unreachable" | "revoked" | "keyMissing"
  /** How an existing Treg server is set up. "limited" is what Workbench asks for. */
  readonly tregAccess?: "limited" | "key" | "unknown"
  /** Address of the server called treg, when it isn't Treg's. */
  readonly tregUrl?: string
  /** A Codex that asks for every permission, whatever it was told. */
  readonly ignoresScopes?: boolean
  /** A Codex that still holds a permission from an earlier connection. */
  readonly holdsGrant?: boolean
  /** A Treg server the member turned off in Codex. */
  readonly tregOff?: boolean
  /** A Treg server from a project's file, which Claude Code uses once the member approved it. */
  readonly tregProject?: "approved" | "waiting"
  /** An agent that stops answering about Treg once it is connected. */
  readonly silentAfterSignIn?: boolean
  /** Another source the member added for last30days. */
  readonly otherSource?: boolean
  /** The commit GitHub sends instead of the one it was asked for. */
  readonly sends?: string
  /** GitHub never finishes sending. */
  readonly stalls?: boolean
  /** Every command of the agent waits until the test calls `release`. */
  readonly holds?: boolean
  /** Leaves a program running that holds the output of the version check. */
  readonly background?: boolean
  /** False for a Codex without `codex app-server`. */
  readonly appServer?: boolean
  /** A copy of the real program, which then runs the session and lists its tool servers. Everything else, the sign-in included, stays made up. */
  readonly real?: string
  /** The real program runs as the member sees it, so a test types into it. Only for Claude Code. */
  readonly interactive?: boolean
  /** Draws its line as the real agents do, and works on whatever it is told until somebody types "rest". */
  readonly takesRequests?: boolean
  /** Tool servers that the profile and its plugins already have, as the agent's own command lists them. `plugin` says that one isn't in Codex's own file. */
  readonly servers?: readonly { readonly name: string, readonly url?: string, readonly command?: string, readonly args?: readonly string[], readonly env?: Readonly<Record<string, string>>, readonly plugin?: boolean }[]
  /** A newer version is out, and the agent updates itself. Its command is gone for a moment while it does, or until `release`. */
  readonly updates?: boolean | "held"
  /** How unattended work ends. "held" goes on until `release`, and uses the tools that a test asks for meanwhile. */
  readonly work?: "done" | "failed" | "held"
  /** Requests `codex app-server` never answers. */
  readonly ignores?: readonly string[]
}

/** What Python and Git answer. A missing one isn't installed. */
export interface FakeRuntime {
  readonly python?: string
  readonly git?: boolean
}

/** What an installed last30days engine answers. */
export interface FakeEngine {
  readonly options: readonly string[]
  /** Exit code of its own check. */
  readonly preflight: number
}

type Command = "claude" | "codex"

/** One tool server of a session as its agent knows it. */
export interface SessionServer {
  /** "workbench" or the product. */
  readonly id: string
  readonly name: string
  /** The link's program: Workbench's own on Linux and macOS, a small one of its own on Windows. */
  readonly command: string
  readonly args: readonly string[]
  readonly secret: string
}

/** A piece of work that an agent got without anybody there. */
export interface UnattendedStart {
  readonly pid: number
  readonly folder: string
  readonly args: readonly string[]
  readonly prompt: string
}

/** An answer as the agent got it. */
export interface ToolReply {
  readonly content?: readonly { readonly type: string, readonly text?: string, readonly data?: string, readonly mimeType?: string }[]
  readonly isError?: boolean
  readonly tools?: readonly { readonly name: string, readonly description?: string, readonly annotations?: { readonly destructiveHint?: boolean } }[]
  /** Every tool server a real agent knows in this session. */
  readonly servers?: readonly { readonly name: string, readonly status?: string, readonly runtimeStatus?: string | null, readonly tools?: number }[]
  /** The variables that a shell command of the real Codex gets. */
  readonly shell?: string
  /** The tools could no longer be reached. */
  readonly failed?: string
  /** When the agent sent its call and when it had the answer, by the clock of this computer. */
  readonly asked: number
  readonly answered: number
}

const windows = process.platform === "win32"
const FAKE = join(import.meta.dirname, "fake-agent.mjs")
const FAKE_RUNTIME = join(import.meta.dirname, "fake-runtime.mjs")
/** Variables a program needs to start at all, or to reach the keyring. Nothing about the real member's agents is passed on. */
const SYSTEM = ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "windir", "ProgramFiles", "ProgramData", "NUMBER_OF_PROCESSORS", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "LANG"]

/** A test says itself whether its member has Python or Git, whatever the computer that runs it has. */
const PROVIDED = /^(git|py|python[\d.]*)$/

/** A throwaway member account: its own home, profiles, app data and PATH. */
export class Computer {
  readonly home: string
  readonly data: string
  readonly temp: string
  readonly env: Readonly<Record<string, string>>
  /** Everything the test made for this member. */
  readonly #made: string
  readonly #root: string
  readonly #bin: string
  /** The folders of the system's own programs. */
  readonly #system: readonly string[]

  private constructor(made: string, member: string) {
    this.#made = made
    const root = join(made, member)
    this.#root = root
    this.#bin = join(root, "bin")
    this.home = join(root, "home")
    this.data = join(root, "data")
    this.temp = join(root, "temp")
    this.#system = windows
      ? [join(process.env["SystemRoot"] ?? "C:\\Windows", "System32"), join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")]
      : [join(root, "system")]
    this.env = {
      ...Object.fromEntries(SYSTEM.flatMap(name => process.env[name] ? [[name, process.env[name]]] : [])),
      PATH: [this.#bin, ...this.#system].join(delimiter),
      HOME: this.home,
      USERPROFILE: this.home,
      APPDATA: join(this.home, "AppData", "Roaming"),
      LOCALAPPDATA: join(this.home, "AppData", "Local"),
      TEMP: this.temp,
      TMP: this.temp,
      CLAUDE_CONFIG_DIR: join(this.home, ".claude"),
      CODEX_HOME: join(this.home, ".codex"),
      ...(!windows && { SHELL: "/bin/sh" }),
    }
  }

  /** The member's name becomes part of every path, as it does on a real computer. Everything lies in one folder. */
  static async create(member = "member", within = tmpdir()): Promise<Computer> {
    const computer = new Computer(await mkdtemp(join(within, "workbench-")), member)
    for (const folder of [computer.#bin, computer.data, computer.temp, computer.home, join(computer.home, ".codex"), join(computer.home, ".claude")]) {
      await mkdir(folder, { recursive: true })
    }
    if (!windows) {
      for (const folder of computer.#system) await linkPrograms(folder)
      // A login shell starts from the PATH of the real system, so the profile names the member's own.
      await writeFile(join(computer.home, ".profile"), `PATH="${computer.env["PATH"]}"\nexport PATH\n`)
    }
    return computer
  }

  /** Puts an agent on PATH, or changes the state of one that is there. */
  async install(command: Command, agent: FakeAgent): Promise<void> {
    await rm(`${this.#state(command)}.released`, { force: true })
    await writeFile(this.#state(command), JSON.stringify(agent))
    await this.#put(command, `"${FAKE}" ${command} "${this.#state(command)}"`)
  }

  /** Puts a copy of a real program on PATH, without anything made up in between. Only for Windows. */
  async provideReal(command: string, program: string): Promise<void> {
    await writeFile(this.#file(command), `@"${program.replaceAll("/", "\\")}" %*\r\n`)
  }

  /** Lets go of everything the agent holds, or only of what it does in one folder. */
  async release(command: Command, folder?: string): Promise<void> {
    await writeFile(`${this.#state(command)}.released${folder === undefined ? "" : `-${basename(folder)}`}`, "")
  }

  /** Processes of the commands that waited for `release`, whether or not they still run. */
  async held(command: Command): Promise<number[]> {
    const pids = await readFile(`${this.#state(command)}.held`, "utf8").catch(() => "")
    return pids.split("\n").filter(Boolean).map(Number)
  }

  /** False while nobody could start the agent. */
  has(command: Command): boolean {
    return existsSync(this.#file(command))
  }

  /** Takes an agent off PATH. */
  async uninstall(command: Command): Promise<void> {
    await rm(this.#file(command))
  }

  /** Puts Python and Git on PATH, or takes them off. */
  async provide({ python, git = false }: FakeRuntime): Promise<void> {
    await rm(this.#file("python3"), { force: true })
    await rm(this.#file("git"), { force: true })
    if (python !== undefined) await this.#put("python3", `"${FAKE_RUNTIME}" "${this.#calls}" python ${python}`)
    if (git) await this.#put("git", `"${FAKE_RUNTIME}" "${this.#calls}" git`)
  }

  /** Every request to Python and Git. */
  async runtimeCalls(): Promise<string[]> {
    return (await readFile(this.#calls, "utf8")).trim().split("\n")
  }

  /** Puts a separate copy of the last30days skill into a folder of this member. */
  async addSkill(folder: string, engine: FakeEngine, version = "4.10.0"): Promise<void> {
    const skill = join(this.home, folder, "skills", "last30days")
    await mkdir(join(skill, "scripts"), { recursive: true })
    await writeFile(join(skill, "SKILL.md"), `---\nname: last30days\nversion: "${version}"\n---\n`)
    await writeFile(join(skill, "scripts", "last30days.py"), JSON.stringify(engine))
  }

  /** Grants what an agent asked Treg for, the way Treg's page does. */
  async approveTreg(command: Command): Promise<void> {
    await writeFile(`${this.#state(command)}.treg-approved`, "")
  }

  /** Finishes a sign-in the way the provider's page does. */
  async finishSignIn(command: Command): Promise<void> {
    const agent = JSON.parse(await readFile(this.#state(command), "utf8")) as FakeAgent
    await writeFile(this.#state(command), JSON.stringify({ ...agent, signedIn: true }))
    await writeFile(`${this.#state(command)}.signed-in`, "")
  }

  /** Every interactive session so far, with the arguments it got. */
  async sessions(command: Command): Promise<{ pid: number, folder: string, args: string[] }[]> {
    const lines = await readFile(`${this.#state(command)}.sessions`, "utf8").catch(() => "")
    return lines.split("\n").filter(Boolean).map(line => JSON.parse(line) as { pid: number, folder: string, args: string[] })
  }

  /** Every piece of unattended work so far. */
  async work(command: Command): Promise<UnattendedStart[]> {
    const lines = await readFile(`${this.#state(command)}.work`, "utf8").catch(() => "")
    return lines.split("\n").filter(Boolean).map(line => JSON.parse(line) as UnattendedStart)
  }

  /** A new folder in the member's home. */
  async folder(name: string): Promise<string> {
    const folder = join(this.home, name)
    await mkdir(folder, { recursive: true })
    return folder
  }

  /** The process of the last interactive session. */
  async session(command: Command): Promise<number> {
    return Number(await readFile(`${this.#state(command)}.session`, "utf8"))
  }

  /**
   * Lets the running agent use one of its session's tools, the way a model would. Without a tool it lists them. A
   * product's own tool has the product in front here, such as mentat_add_entry. `folder` names one of several sessions.
   * `waitMs` is how long the answer may take.
   */
  async ask(command: Command, tool?: string, input: object = {}, folder?: string, waitMs = 60_000): Promise<ToolReply> {
    const id = randomUUID()
    const answer = `${this.#state(command)}.answer-${id}`
    const draft = `${this.#state(command)}.draft-${id}`
    await writeFile(draft, JSON.stringify({ tool, input, folder }))
    await rename(draft, `${this.#state(command)}.ask-${id}`)
    const until = Date.now() + waitMs
    while (!existsSync(answer)) {
      if (Date.now() > until) throw new Error(`${tool ?? "The list of tools"} got no answer`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return JSON.parse(await readFile(answer, "utf8")) as ToolReply
  }

  /** How the running agent was told to reach its session's tool servers, and what else the session turned off. */
  async link(command: Command): Promise<{ servers: SessionServer[], settings: Record<string, unknown> }> {
    const { servers } = JSON.parse(await readFile(`${this.#state(command)}.server`, "utf8")) as { servers: SessionServer[] }
    return { servers, settings: JSON.parse(await readFile(`${this.#state(command)}.settings`, "utf8")) as Record<string, unknown> }
  }

  async calls(command: Command): Promise<string[]> {
    return (await readFile(`${this.#state(command)}.calls`, "utf8")).trim().split("\n")
  }

  /** What the publishers' installers have put on this computer. Chromium and the shell keep their own files in the same home. */
  installedByPublishers(): string[] {
    const suffix = windows ? ".exe" : ""
    const codex = windows ? join(this.env["LOCALAPPDATA"] ?? "", "Programs", "OpenAI") : join(this.home, ".local", "bin", "codex")
    return [
      join(this.home, ".local", "bin", `claude${suffix}`),
      join(this.home, ".local", "share", "claude"),
      codex,
      join(this.home, ".codex", "packages"),
    ].filter(path => existsSync(path))
  }

  async settings(): Promise<unknown> {
    return JSON.parse(await readFile(join(this.data, "settings.json"), "utf8"))
  }

  /** Refuses every change of the settings until the returned function runs. */
  async lockSettings(): Promise<() => Promise<void>> {
    const settings = join(this.data, "settings.json")
    const aside = join(this.data, "aside.json")
    // A folder in its place refuses the file on every system.
    await rename(settings, aside)
    await mkdir(settings)
    return async () => {
      await rmdir(settings)
      await rename(aside, settings)
    }
  }

  /** Stops what an agent installed with `background` left running. */
  async stopBackground(command: Command): Promise<void> {
    process.kill(Number(await readFile(`${this.#state(command)}.background`, "utf8")))
  }

  async dispose(): Promise<void> {
    // A test that failed may have left one waiting.
    for (const command of ["claude", "codex"] as const) await this.release(command)
    await rm(this.#made, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }

  get #calls(): string {
    return join(this.#root, "runtime.calls")
  }

  async #put(name: string, script: string): Promise<void> {
    const call = `"${process.execPath}" ${script}`
    const file = this.#file(name)
    // cmd.exe reads its files in an old code page, which may not have the letters of the member's name.
    await writeFile(file, windows ? `@ECHO off\r\n${call.replaceAll(`${this.#root}\\`, "%~dp0..\\")} %*\r\n` : `#!/bin/sh\nexec ${call} "$@"\n`)
    await chmod(file, 0o755)
  }

  #file(command: string): string {
    return join(this.#bin, windows ? `${command}.cmd` : command)
  }

  #state(command: Command): string {
    return join(this.#root, `${command}.json`)
  }
}

/** Links every program of the system into one folder, without those that a test provides. */
async function linkPrograms(folder: string): Promise<void> {
  await mkdir(folder)
  const programs = new Map<string, string>()
  for (const source of ["/bin", "/usr/bin"]) {
    for (const name of await readdir(source)) if (!PROVIDED.test(name)) programs.set(name, join(source, name))
  }
  await Promise.all([...programs].map(([name, file]) => symlink(file, join(folder, name))))
}
