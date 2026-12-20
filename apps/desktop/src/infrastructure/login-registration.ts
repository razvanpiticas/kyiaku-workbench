import { spawn } from "node:child_process"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { run } from "@workbench/agents"
import { writeWhole } from "@workbench/helper/whole-file"
import { removeMacStartup } from "@workbench/packaging/remove"

import type { LoginRegistration } from "../application/presence.ts"

const SYSTEM_TIMEOUT_MS = 15_000

export interface LoginEntry {
  /** The entry's own name. Removing Workbench deletes the entry by it. */
  readonly name: string
  /** What the system shows the member. */
  readonly label: string
  readonly file: string
  readonly args: readonly string[]
  /**
   * Has the program run `args` in a process of its own. Linux has no service that would, and a plain child
   * keeps the desktop's open files and connections for as long as it runs.
   */
  readonly launchArgs: readonly string[]
  /** Private folder for the short-lived file that describes a Windows task. */
  readonly folder: string
}

/** Registers for this member only. No system here asks for administrator rights. */
export function createLoginRegistration(entry: LoginEntry): LoginRegistration {
  switch (process.platform) {
    case "win32": return new WindowsLoginTask(entry)
    case "darwin": return new MacLaunchAgent(entry)
    case "linux": return new LinuxAutostart(entry)
    default: throw new Error(`Workbench has no login startup on ${process.platform}`)
  }
}

class WindowsLoginTask implements LoginRegistration {
  readonly #entry: LoginEntry

  constructor(entry: LoginEntry) {
    this.#entry = entry
  }

  async isRegistered(): Promise<boolean> {
    const { code, stdout } = await this.#tasks("/Query", "/TN", this.#entry.name, "/XML")
    // Windows keeps a task that the member switched off.
    return code === 0 && !/<Enabled>false<\/Enabled>/i.test(stdout)
  }

  async register(): Promise<void> {
    const file = join(this.#entry.folder, `${this.#entry.name}.xml`)
    try {
      await writeFile(file, `\ufeff${windowsTask(this.#entry, await this.#member())}`, "utf16le")
      await this.#change("/Create", "/TN", this.#entry.name, "/XML", file, "/F")
    } finally {
      await rm(file, { force: true })
    }
  }

  async start(): Promise<void> {
    await this.#change("/Run", "/TN", this.#entry.name)
  }

  async remove(): Promise<void> {
    const { code } = await this.#tasks("/Query", "/TN", this.#entry.name)
    if (code === 0) await this.#change("/Delete", "/TN", this.#entry.name, "/F")
  }

  /** The account's own identifier. Its name can equal the computer's name, which Windows then can't tell apart. */
  async #member(): Promise<string> {
    const { stdout } = await system(windowsProgram("whoami.exe"), ["/user", "/fo", "csv", "/nh"])
    const sid = /"(S-1-[\d-]+)"/.exec(stdout)?.[1]
    if (sid === undefined) throw new Error("Windows didn't name the signed-in account")
    return sid
  }

  async #change(...args: string[]): Promise<void> {
    const { code } = await this.#tasks(...args)
    if (code !== 0) throw new Error(`Task Scheduler refused ${args[0]} (${code})`)
  }

  #tasks(...args: string[]) {
    return system(windowsProgram("schtasks.exe"), args)
  }
}

/** Never run on a Mac yet. */
class MacLaunchAgent implements LoginRegistration {
  readonly #entry: LoginEntry

  constructor(entry: LoginEntry) {
    this.#entry = entry
  }

  isRegistered(): Promise<boolean> {
    return exists(this.#plist)
  }

  async register(): Promise<void> {
    await this.remove()
    await mkdir(join(homedir(), "Library", "LaunchAgents"), { recursive: true })
    await writeFile(this.#plist, macLaunchAgent(this.#entry))
    await this.#change("bootstrap", macDomain(), this.#plist)
  }

  async start(): Promise<void> {
    await this.#change("kickstart", `${macDomain()}/${this.#entry.name}`)
  }

  remove(): Promise<void> {
    return removeMacStartup(this.#entry.name, { home: homedir(), unload: unloadMacAgent, removeFile: file => rm(file, { force: true }) })
  }

  get #plist(): string {
    return join(homedir(), "Library", "LaunchAgents", `${this.#entry.name}.plist`)
  }

  async #change(...args: string[]): Promise<void> {
    const { code } = await system("/bin/launchctl", args)
    if (code !== 0) throw new Error(`launchctl refused ${args[0]} (${code})`)
  }
}

/** Ends the helper and forgets its launch agent. Returns launchctl's exit code. */
export async function unloadMacAgent(label: string): Promise<number> {
  return (await system("/bin/launchctl", ["bootout", `${macDomain()}/${label}`])).code
}

function macDomain(): string {
  return `gui/${process.getuid?.() ?? 0}`
}

class LinuxAutostart implements LoginRegistration {
  readonly #entry: LoginEntry

  constructor(entry: LoginEntry) {
    this.#entry = entry
  }

  async isRegistered(): Promise<boolean> {
    if (!await exists(this.#file)) return false
    // Desktops keep an entry that the member switched off.
    return !/^(Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/m.test(await readFile(this.#file, "utf8"))
  }

  async register(): Promise<void> {
    await writeWhole(this.#file, linuxAutostart(this.#entry))
  }

  async start(): Promise<void> {
    const { file, launchArgs } = this.#entry
    const child = spawn(file, [...launchArgs], { detached: true, stdio: "ignore", cwd: homedir(), timeout: SYSTEM_TIMEOUT_MS })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("exit", resolve)
      child.once("error", reject)
    })
    if (code !== 0) throw new Error(`The helper's launch ended with ${code}`)
  }

  remove(): Promise<void> {
    return rm(this.#file, { force: true })
  }

  get #file(): string {
    return join(process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "autostart", `${this.#entry.name}.desktop`)
  }
}

/**
 * A task for one account at its own sign-in. It may run as long as the member is signed in, on battery too. Only the
 * helper's lock keeps a second one away: Windows would silently skip a start while the last helper is still ending.
 * Without a priority Windows runs a task below every other program, and on a busy computer a new helper then misses
 * the time it has to answer.
 */
export function windowsTask({ label, file, args }: LoginEntry, member: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xml(label)}</Description></RegistrationInfo>
  <Triggers><LogonTrigger><UserId>${xml(member)}</UserId></LogonTrigger></Triggers>
  <Principals>
    <Principal id="Member">
      <UserId>${xml(member)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Member">
    <Exec>
      <Command>${xml(file)}</Command>
      <Arguments>${xml(args.map(windowsArgument).join(" "))}</Arguments>
    </Exec>
  </Actions>
</Task>
`
}

/** Starts when the agent is loaded, which is at every sign-in and right after it was added. */
export function macLaunchAgent({ name, file, args }: LoginEntry): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(name)}</string>
  <key>ProgramArguments</key>
  <array>${[file, ...args].map(arg => `<string>${xml(arg)}</string>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
`
}

/** Follows the desktop entry format, where TryExec skips an entry whose program is gone. */
export function linuxAutostart({ label, file, args }: LoginEntry): string {
  return `[Desktop Entry]
Type=Application
Name=${desktopText(label)}
Exec=${[file, ...args].map(desktopArgument).join(" ")}
TryExec=${desktopText(file)}
NoDisplay=true
`
}

/** Quoted the way Windows programs take their command line apart. */
function windowsArgument(argument: string): string {
  return /[\s"]/.test(argument) ? `"${argument.replace(/(\\*)("|$)/g, (_match, slashes: string, quote: string) => `${slashes}${slashes}${quote && "\\\""}`)}"` : argument
}

/** Quotes one argument, protects what a shell would read, and then every backslash and percent sign of the value. */
function desktopArgument(argument: string): string {
  return desktopText(`"${argument.replace(/["`$\\]/g, "\\$&")}"`).replaceAll("%", "%%")
}

function desktopText(text: string): string {
  return text.replaceAll("\\", "\\\\")
}

function xml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;")
}

function windowsProgram(name: string): string {
  const root = process.env["SystemRoot"]
  if (!root) throw new Error("Windows didn't say where it is installed")
  return join(root, "System32", name)
}

function system(file: string, args: readonly string[]) {
  return run({ file, args, env: process.env, cwd: homedir() }, AbortSignal.timeout(SYSTEM_TIMEOUT_MS))
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false
    throw error
  }
}
