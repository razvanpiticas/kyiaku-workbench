import { execFile, spawn } from "node:child_process"
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { currentChannel } from "@workbench/packaging/channel"

import type { Computer } from "./computer.ts"

const run = promisify(execFile)
const windows = process.platform === "win32"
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
    return this.#powershell(`@(Get-ScheduledTask -TaskName '${currentChannel.startupEntry}*' -ErrorAction Ignore |
      Where-Object { $_.Actions.Arguments -and $_.Actions.Arguments.Contains($env:DATA) } |
      ForEach-Object { @{ name = $_.TaskName; command = "$($_.Actions.Execute) $($_.Actions.Arguments)" } })`)
  }

  /** Process numbers of this member's running helpers. */
  async helpers(): Promise<number[]> {
    if (windows) {
      return this.#powershell(`@(Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -and $_.CommandLine.Contains('--helper run') -and $_.CommandLine.Contains($env:DATA) -and -not $_.CommandLine.Contains('--type=') -and $_.Name -notlike 'powershell*'
      } | ForEach-Object { $_.ProcessId })`)
    }
    const pids = (await readdir("/proc")).filter(name => /^\d+$/.test(name))
    const found = await Promise.all(pids.map(async pid => {
      // Chromium rewrites its own command line into one text, with the switches first.
      const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ")
      return command.includes(" --helper ") && command.includes(`--user-data-dir=${this.#computer.data} `) && !command.includes("--type=") ? [Number(pid)] : []
    }))
    return found.flat()
  }

  /** Runs exactly what the system would run at sign-in. */
  async signIn(): Promise<void> {
    for (const { name, command } of await this.entries()) {
      if (windows) await run(join(system32, "schtasks.exe"), ["/Run", "/TN", name])
      else spawn("/bin/sh", ["-c", `exec ${command}`], { env: { ...this.#computer.env }, detached: true, stdio: "ignore" }).unref()
    }
  }

  /** Ends the helper the way signing out does, without asking it. */
  async signOut(): Promise<void> {
    for (const pid of await this.helpers()) process.kill(pid, "SIGKILL")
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

  async clear(): Promise<void> {
    for (const { name } of await this.entries()) {
      if (windows) await run(join(system32, "schtasks.exe"), ["/Delete", "/TN", name, "/F"])
      else await rm(join(this.#autostart, name))
    }
    await this.signOut()
  }

  get #autostart(): string {
    return join(this.#computer.home, ".config", "autostart")
  }

  async #powershell<T>(expression: string): Promise<T> {
    // A PowerShell 7 parent leaves a module path that Windows PowerShell can't use.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"))
    const { stdout } = await run(join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", `ConvertTo-Json -Compress -InputObject ${expression}`], { env: { ...env, DATA: this.#computer.data } })
    return JSON.parse(stdout) as T
  }
}
