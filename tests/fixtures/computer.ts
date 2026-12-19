import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

export interface FakeAgent {
  readonly version: string
  readonly signedIn?: boolean
  readonly email?: string
  readonly plugins?: readonly string[]
  readonly treg?: "none" | "needs-authentication" | "connected"
  readonly delayMs?: number
  /** Leaves a program running that holds the output of the version check. */
  readonly background?: boolean
  /** False for a Codex without `codex app-server`. */
  readonly appServer?: boolean
  /** Requests `codex app-server` never answers. */
  readonly ignores?: readonly string[]
}

type Command = "claude" | "codex"

const windows = process.platform === "win32"
const FAKE = join(import.meta.dirname, "fake-agent.mjs")
/** Variables a program needs to start at all. Nothing about the real member's agents is passed on. */
const SYSTEM = ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "windir", "ProgramFiles", "ProgramData", "NUMBER_OF_PROCESSORS", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "LANG"]

/** A throwaway member account: its own home, profiles, app data and PATH. */
export class Computer {
  readonly home: string
  readonly data: string
  readonly env: Readonly<Record<string, string>>
  readonly #root: string
  readonly #bin: string

  private constructor(root: string) {
    this.#root = root
    this.#bin = join(root, "bin")
    this.home = join(root, "home")
    this.data = join(root, "data")
    const system = windows
      ? [join(process.env["SystemRoot"] ?? "C:\\Windows", "System32"), join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")]
      : ["/usr/bin", "/bin"]
    this.env = {
      ...Object.fromEntries(SYSTEM.flatMap(name => process.env[name] ? [[name, process.env[name]]] : [])),
      PATH: [this.#bin, ...system].join(delimiter),
      HOME: this.home,
      USERPROFILE: this.home,
      APPDATA: join(this.home, "AppData", "Roaming"),
      LOCALAPPDATA: join(this.home, "AppData", "Local"),
      TEMP: join(root, "temp"),
      TMP: join(root, "temp"),
      CLAUDE_CONFIG_DIR: join(this.home, ".claude"),
      CODEX_HOME: join(this.home, ".codex"),
      ...(!windows && { SHELL: "/bin/sh" }),
    }
  }

  static async create(): Promise<Computer> {
    const computer = new Computer(await mkdtemp(join(tmpdir(), "workbench-")))
    for (const folder of [computer.#bin, computer.data, join(computer.#root, "temp"), computer.home, join(computer.home, ".codex"), join(computer.home, ".claude")]) {
      await mkdir(folder, { recursive: true })
    }
    // A login shell starts from the system's PATH, so the profile adds the member's folder like a real one does.
    if (!windows) await writeFile(join(computer.home, ".profile"), `PATH="${computer.#bin}:$PATH"\nexport PATH\n`)
    return computer
  }

  /** Puts an agent on PATH, or changes the state of one that is there. */
  async install(command: Command, agent: FakeAgent): Promise<void> {
    await writeFile(this.#state(command), JSON.stringify(agent))
    const call = `"${process.execPath}" "${FAKE}" ${command} "${this.#state(command)}"`
    const file = this.#file(command)
    await writeFile(file, windows ? `@ECHO off\r\n${call} %*\r\n` : `#!/bin/sh\nexec ${call} "$@"\n`)
    await chmod(file, 0o755)
  }

  /** Takes an agent off PATH. */
  async uninstall(command: Command): Promise<void> {
    await rm(this.#file(command))
  }

  /** Finishes a sign-in the way the provider's page does. */
  async finishSignIn(command: Command): Promise<void> {
    const agent = JSON.parse(await readFile(this.#state(command), "utf8")) as FakeAgent
    await writeFile(this.#state(command), JSON.stringify({ ...agent, signedIn: true }))
    await writeFile(`${this.#state(command)}.signed-in`, "")
  }

  /** The process of the last interactive session. */
  async session(command: Command): Promise<number> {
    return Number(await readFile(`${this.#state(command)}.session`, "utf8"))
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
    await rm(this.#root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }

  #file(command: Command): string {
    return join(this.#bin, windows ? `${command}.cmd` : command)
  }

  #state(command: Command): string {
    return join(this.#root, `${command}.json`)
  }
}
