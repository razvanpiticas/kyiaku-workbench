import { execFile, spawn } from "node:child_process"
import { createPublicKey, type KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { _electron, expect } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { endProgramsIn } from "../../apps/desktop/src/infrastructure/running-programs.ts"
import type { Workbench } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"

const run = promisify(execFile)
const ARTIFACTS = join(import.meta.dirname, "..", "..", "artifacts")
export const POWERSHELL = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

export const INSTALLER = join(ARTIFACTS, "packages", "workbench-test-win-x64.exe")
/** Where Windows keeps what opens a link of the test package. */
const LINKS = `HKCU:\\Software\\Classes\\${currentChannel.scheme}`
/** The packaged program, whose files the installer puts into its folder. */
export const PROGRAM = join(ARTIFACTS, "packages", "win-unpacked")

/**
 * What Windows PowerShell remembers of the modules on this computer, for the installer and the installed program. A new
 * member has none, so each of their starts of PowerShell looks through every module: about 20 seconds each on GitHub's
 * runners with their hundreds of modules, and an installation with its removal starts it ten times. The terminals of the
 * end-to-end tests go without it, because a PowerShell that a test types into ended late with it.
 */
export const MODULE_CACHE = process.platform === "win32"
  ? { PSModuleAnalysisCachePath: process.env["PSModuleAnalysisCachePath"] ?? join(process.env["LOCALAPPDATA"] ?? "", "Microsoft", "Windows", "PowerShell", "ModuleAnalysisCache") }
  : {}

export function installedFolder(computer: Computer): string {
  return join(computer.home, "AppData", "Local", "Programs", "Workbench Test")
}

export async function trustRoot(): Promise<KeyObject> {
  return createPublicKey(await readFile(join(ARTIFACTS, "signing", "test-release-key.pub.pem")))
}

export async function signerThumbprint(): Promise<string> {
  return readFile(join(ARTIFACTS, "signing", "test-code-signing.thumbprint"), "utf8")
}

/** Status and signer of a file. An intact file with an untrusted test certificate reads as UnknownError. */
export async function authenticode(file: string): Promise<{ status: string, thumbprint: string }> {
  const { stdout } = await powershell("$s = Get-AuthenticodeSignature -LiteralPath $env:SIGNED_FILE; \"$($s.Status) $($s.SignerCertificate.Thumbprint)\"", { SIGNED_FILE: file })
  const [status = "", thumbprint = ""] = stdout.trim().split(" ")
  return { status, thumbprint }
}

export function powershell(command: string, env: Record<string, string> = {}) {
  // A PowerShell 7 parent leaves a module path that Windows PowerShell can't use.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"))
  return run(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", command], { env: { ...clean, ...env } })
}

/** Starts a program as the throwaway member and leaves it running. */
export function startAs(computer: Computer, file: string, args: readonly string[] = []): void {
  spawn(file, [...args], { env: { ...computer.env, ...MODULE_CACHE }, detached: true, stdio: "ignore" }).unref()
}

/** Opens the installed program in a way the test can drive. */
export async function openInstalled(computer: Computer, args: readonly string[] = []): Promise<Workbench> {
  const app = await _electron.launch({
    executablePath: join(installedFolder(computer), "Workbench Test.exe"), args: [`--user-data-dir=${computer.data}`, ...args], env: { ...computer.env, ...MODULE_CACHE },
  })
  return { app, window: await app.firstWindow() }
}

/**
 * Puts the packaged program where the installer would, without running it. `install.spec.ts` proves that both leave the
 * same files. The program belongs to this member alone and goes with the member's folder, so nothing is uninstalled.
 * Only a test of the installer, the uninstaller or what they register needs `install`.
 */
export async function place(computer: Computer): Promise<void> {
  await cp(PROGRAM, installedFolder(computer), { recursive: true })
}

/**
 * Installs the test package without a window. Windows keeps one installation of it for each account, and the next one
 * goes to the same folder. The folder is named here, so an entry that a stopped run left behind decides nothing.
 */
export async function install(computer: Computer): Promise<void> {
  // The installer reads the rest of its command line as the folder, so nothing may be quoted.
  await run(INSTALLER, ["/S", `/D=${installedFolder(computer)}`], { env: { ...computer.env, ...MODULE_CACHE }, windowsVerbatimArguments: true })
}

/** Takes away the entry that a stopped run left behind, so the installer chooses the folder by itself again. */
export async function forgetInstallation(computer: Computer): Promise<void> {
  const { stdout } = await powershell("(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object DisplayName -like 'Workbench Test*').DisplayName")
  if (stdout.trim() === "") return
  await install(computer)
  await removeSilently(computer)
}

async function runAs(computer: Computer, file: string, args: readonly string[]): Promise<void> {
  await run(file, [...args], { env: { ...computer.env, ...MODULE_CACHE } })
}

/** The login tasks with exactly these names. Copies run from source register their own, under longer ones. */
export function tasksNamed(...names: string[]): string {
  return `Get-ScheduledTask -TaskName '${currentChannel.startupEntry}*' -ErrorAction Ignore | Where-Object TaskName -in ${names.map(name => `'${name}'`).join(", ")}`
}

/** Adds a task that does nothing at login. */
export async function registerAtLogin(name: string): Promise<void> {
  await powershell(`
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit 0'
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName '${name}' -Action $action -Trigger $trigger -Principal $principal -ErrorAction Stop | Out-Null`)
}

/** Names of the programs whose file is in the folder. */
export async function running(folder: string): Promise<string> {
  const { stdout } = await powershell(
    "(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(\"$env:FOLDER\\\", 'OrdinalIgnoreCase') }).Name",
    { FOLDER: folder })
  return stdout.trim()
}

export interface SeenProgram {
  readonly pid: number
  readonly file: string
  /** It showed a window at some moment. */
  readonly window: boolean
}

/** Get-Process's own Path retries for nearly a second on a program that just starts or ends, which can be all of its life. */
const PROGRAM_FILE = `Add-Type -Namespace Native -Name Program -MemberDefinition '
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, System.Text.StringBuilder file, ref int length);
  public static string FileOf(IntPtr process) {
    var file = new System.Text.StringBuilder(1024);
    int length = file.Capacity;
    return QueryFullProcessImageName(process, 0, file, ref length) ? file.ToString() : "";
  }'`

/** Every program of this name that ran while the work went on, however short. */
export async function programsDuring(name: string, work: () => Promise<void>): Promise<SeenProgram[]> {
  const watch = `${PROGRAM_FILE}
  while ($true) {
    Get-Process -Name '${name}' -ErrorAction Ignore | ForEach-Object {
      # One that has just ended has no handle any more.
      $file = try { [Native.Program]::FileOf($_.Handle) } catch { "" }
      if ($file) { "$($_.Id)|$($_.MainWindowHandle)|$file" }
    }
    "seen"
    Start-Sleep -Milliseconds 20
  }`
  const watcher = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${watch}`], { stdio: ["ignore", "pipe", "ignore"] })
  let output = ""
  watcher.stdout.setEncoding("utf8").on("data", (text: string) => { output += text })
  try {
    await expect.poll(() => output, { timeout: 60_000 }).toContain("seen")
    await work()
  } finally {
    watcher.kill()
  }
  const seen = new Map<number, SeenProgram>()
  for (const [, pid, window, file = ""] of output.matchAll(/^(\d+)\|(-?\d+)\|(.+?)\r?$/gm)) {
    const known = seen.get(Number(pid))
    seen.set(Number(pid), { pid: Number(pid), file, window: known?.window === true || Number(window) !== 0 })
  }
  return [...seen.values()]
}

/**
 * Removes an installed Workbench without a window and waits until it is gone. The uninstaller starts a copy of
 * itself and ends at once with code 0, so its exit says only that the removal began.
 */
export async function removeSilently(computer: Computer): Promise<void> {
  const uninstaller = join(installedFolder(computer), "Uninstall Workbench Test.exe")
  if (!existsSync(uninstaller)) return
  await runAs(computer, uninstaller, ["/S"])
  await expect.poll(async () => [existsSync(installedFolder(computer)), await installedProgram(computer)], { timeout: 120_000 }).toEqual([false, ""])
}

/**
 * Ends what a test left running, however it ended. A failed one can leave a window of the installer open, or one of
 * the uninstaller, which runs from a copy in the member's temporary folder.
 */
export async function endPrograms(computer: Computer): Promise<void> {
  await endProgramsIn(...[dirname(INSTALLER), computer.temp, installedFolder(computer)].filter(folder => existsSync(folder)))
}

/**
 * The program that Windows starts for the test package's links, or nothing. The packaged program names itself there when
 * it starts, and only the uninstaller takes it away.
 */
export async function linkProgram(): Promise<string> {
  const { stdout } = await powershell(`(Get-ItemProperty '${LINKS}\\shell\\open\\command' -ErrorAction Ignore).'(default)'`)
  return stdout.trim()
}

/** Leaves nothing of a test behind. */
export async function cleanUp(computer: Computer): Promise<void> {
  await endPrograms(computer)
  await removeSilently(computer)
  // A program that was only placed has no uninstaller.
  if (process.platform === "win32" && (await linkProgram()).includes(installedFolder(computer))) await powershell(`Remove-Item '${LINKS}' -Recurse`)
  await computer.dispose()
}

/** The name under which Windows lists this member's Workbench among the installed apps, or nothing. */
export async function installedProgram(computer: Computer): Promise<string> {
  const { stdout } = await powershell(
    "(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object { $_.DisplayName -like 'Workbench Test*' -and $_.UninstallString.Contains($env:FOLDER) }).DisplayName",
    { FOLDER: installedFolder(computer) })
  return stdout.trim()
}

/** A window found by its title and its program's folder, and used through the system's own accessibility tree. */
export class NativeWindow {
  readonly #title: string
  readonly #folder: string
  readonly #seconds: number

  /** Gives up after the seconds. */
  constructor(title: string, folder: string, seconds = 120) {
    this.#title = title
    this.#folder = folder
    this.#seconds = seconds
  }

  static setup(): NativeWindow {
    return new NativeWindow("Workbench Test Setup", dirname(INSTALLER))
  }

  static workbench(computer: Computer): NativeWindow {
    return new NativeWindow("Workbench", installedFolder(computer))
  }

  static uninstaller(computer: Computer): NativeWindow {
    return new NativeWindow("Workbench Test Uninstall", computer.temp)
  }

  async press(name: string): Promise<void> {
    await this.#act("press", "-Name", name)
  }

  /** Waits for the text and returns everything the window says. */
  async read(name: string): Promise<string> {
    return (await this.#act("read", "-Name", name)).stdout
  }

  async save(file: string): Promise<void> {
    await this.#act("save", "-File", file)
  }

  async close(): Promise<void> {
    await this.#act("close")
  }

  #act(action: string, ...args: string[]) {
    return run(POWERSHELL, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "window.ps1"),
      "-Action", action, "-Title", this.#title, "-Folder", this.#folder, "-Seconds", String(this.#seconds), ...args,
    ], { timeout: (this.#seconds + 30) * 1000 })
  }
}
