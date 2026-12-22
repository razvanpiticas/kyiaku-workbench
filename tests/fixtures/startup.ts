import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { chmod, mkdir, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { BACKGROUND_SWITCH, HELPER_COMMAND, HELPER_SWITCH } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"

import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import type { Computer } from "./computer.ts"

const run = promisify(execFile)
const windows = process.platform === "win32"
const END_TIMEOUT_MS = 30_000
const END_POLL_MS = 20
const system32 = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32")

export interface StartupEntry {
  readonly name: string
  readonly command: string
}

type Member = Pick<Computer, "home" | "data" | "env">

/**
 * What one throwaway member runs at sign-in, read from the system itself. Task Scheduler belongs to the real
 * account, so entries and helpers count only when they name this member's data folder.
 */
export class Startup {
  readonly #computer: Member

  constructor(computer: Member) {
    this.#computer = computer
  }

  async entries(): Promise<StartupEntry[]> {
    if (!windows) {
      const files = await readdir(this.#autostart).catch(() => [])
      return Promise.all(files.map(async name => ({
        name, command: /^Exec=(.+)$/m.exec(await readFile(join(this.#autostart, name), "utf8"))?.[1] ?? "",
      })))
    }
    return this.#powershell(`@(${this.#ownTasks} | ForEach-Object { @{ name = $_.TaskName; command = "$($_.Actions.Execute) $($_.Actions.Arguments)" } })`)
  }

  /** Process numbers of this member's running helpers. */
  helpers(): Promise<number[]> {
    return this.#programs(`${HELPER_SWITCH} ${HELPER_COMMAND.run}`, HELPER_SWITCH)
  }

  /** Process numbers of this member's Workbench that the helper started. */
  background(): Promise<number[]> {
    return this.#programs(BACKGROUND_SWITCH, BACKGROUND_SWITCH)
  }

  /** Those with these words in their command line. Chromium puts its switches first on Linux, so one of them has to do there. */
  async #programs(words: string, only: string): Promise<number[]> {
    if (windows) {
      return this.#powershell(`@(Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -and $_.CommandLine.Contains('${words}') -and $_.CommandLine.Contains($env:DATA) -and -not $_.CommandLine.Contains('--type=') -and $_.Name -notlike 'powershell*'
      } | ForEach-Object { $_.ProcessId })`)
    }
    const pids = (await readdir("/proc")).filter(name => /^\d+$/.test(name))
    const found = await Promise.all(pids.map(async pid => {
      // Chromium rewrites its own command line into one text, with the switches first.
      const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ")
      return command.includes(` ${only} `) && command.includes(`--user-data-dir=${this.#computer.data} `) && !command.includes("--type=") ? [Number(pid)] : []
    }))
    return found.flat()
  }

  /** The program file of every running helper. */
  async helperPrograms(): Promise<string[]> {
    const pids = await this.helpers()
    if (!windows) return Promise.all(pids.map(pid => readlink(`/proc/${pid}/exe`)))
    return this.#powershell(`@(Get-CimInstance Win32_Process | Where-Object { @(${pids.join(",")}) -contains $_.ProcessId } | ForEach-Object { $_.ExecutablePath })`)
  }

  /** Runs exactly what the system would run at sign-in. */
  async signIn(): Promise<void> {
    for (const { name, command } of await this.entries()) {
      if (windows) await run(join(system32, "schtasks.exe"), ["/Run", "/TN", name])
      else this.#launch(command).unref()
    }
  }

  /** Runs the registered command beside a helper that is there already, and gives back its exit code once it ended. */
  async runAgain(): Promise<number[]> {
    if (windows) {
      return this.#powershell(`@(${this.#ownTasks} | ForEach-Object {
        (Start-Process -FilePath $_.Actions.Execute -ArgumentList $_.Actions.Arguments -WindowStyle Hidden -Wait -PassThru).ExitCode
      })`)
    }
    return Promise.all((await this.entries()).map(async ({ command }) => {
      const [code] = await once(this.#launch(command), "exit") as [number]
      return code
    }))
  }

  /** Ends the helper the way signing out does, without asking it. Nothing of it is left afterwards, its lock included. */
  async signOut(): Promise<void> {
    for (const pid of await this.helpers()) process.kill(pid, "SIGKILL")
    // The system takes back a program's files only some time after the signal.
    const folder = new HelperFolder(this.#computer.data)
    const until = Date.now() + END_TIMEOUT_MS
    while (await folder.isHeld() || (await this.helpers()).length > 0) {
      if (Date.now() > until) throw new Error("The helper still runs after the sign-out")
      await delay(END_POLL_MS)
    }
  }

  /** Holds the helper where it is. It still runs, but answers nobody and can't be asked to end. */
  async freeze(): Promise<void> {
    const pids = await this.helpers()
    if (!windows) return pids.forEach(pid => process.kill(pid, "SIGSTOP"))
    await this.#powershell(`@(
      Add-Type -Namespace Native -Name Process -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);'
      ${pids.map(pid => `[Native.Process]::NtSuspendProcess((Get-Process -Id ${pid}).Handle)`).join("; ")})`)
  }

  /** Switches the entry off with the system's own setting instead of Workbench. */
  async switchOff(): Promise<void> {
    for (const { name } of await this.entries()) {
      if (windows) await run(join(system32, "schtasks.exe"), ["/Change", "/TN", name, "/DISABLE"])
      else await writeFile(join(this.#autostart, name), `${await readFile(join(this.#autostart, name), "utf8")}Hidden=true\n`)
    }
  }

  /** Makes registering fail until the returned function ran. */
  async block(): Promise<() => Promise<void>> {
    if (windows) {
      // Workbench describes the task in this folder first.
      await run(join(system32, "icacls.exe"), [this.#computer.data, "/deny", `${process.env["USERNAME"] ?? ""}:(WD)`])
      return async () => { await run(join(system32, "icacls.exe"), [this.#computer.data, "/remove:d", process.env["USERNAME"] ?? ""]) }
    }
    await mkdir(this.#autostart, { recursive: true })
    await chmod(this.#autostart, 0o555)
    return () => chmod(this.#autostart, 0o755)
  }

  /** True when this account still writes where block() closed: root, and an elevated Windows administrator such as GitHub's runner. */
  async writesPastBlock(): Promise<boolean> {
    const probe = join(windows ? this.#computer.data : this.#autostart, `write-probe-${crypto.randomUUID()}`)
    try {
      await writeFile(probe, "", { flag: "wx" })
    } catch {
      return false
    }
    await rm(probe)
    return true
  }

  async clear(): Promise<void> {
    for (const { name } of await this.entries()) {
      if (windows) await run(join(system32, "schtasks.exe"), ["/Delete", "/TN", name, "/F"])
      else await rm(join(this.#autostart, name))
    }
    await this.signOut()
  }

  #launch(command: string) {
    return spawn("/bin/sh", ["-c", `exec ${command}`], { env: { ...this.#computer.env }, detached: true, stdio: "ignore" })
  }

  get #ownTasks(): string {
    return `Get-ScheduledTask -TaskName '${currentChannel.startupEntry}*' -ErrorAction Ignore |
      Where-Object { $_.Actions.Arguments -and $_.Actions.Arguments.Contains($env:DATA) }`
  }

  get #autostart(): string {
    return join(this.#computer.home, ".config", "autostart")
  }

  async #powershell<T>(expression: string): Promise<T> {
    // A PowerShell 7 parent leaves a module path that Windows PowerShell can't use.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"))
    const { stdout } = await run(join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject ${expression}`], { env: { ...env, DATA: this.#computer.data } })
    return JSON.parse(stdout) as T
  }
}
