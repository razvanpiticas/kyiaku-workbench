import { execFile, spawn } from "node:child_process"
import { createPublicKey, type KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { _electron, expect } from "@playwright/test"

import type { Workbench } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"

const run = promisify(execFile)
const ARTIFACTS = join(import.meta.dirname, "..", "..", "artifacts")
const POWERSHELL = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

export const INSTALLER = join(ARTIFACTS, "packages", "workbench-test-0.1.0-win-x64.exe")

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
  spawn(file, [...args], { env: { ...computer.env }, detached: true, stdio: "ignore" }).unref()
}

/** Opens the installed program in a way the test can drive. */
export async function openInstalled(computer: Computer): Promise<Workbench> {
  const app = await _electron.launch({
    executablePath: join(installedFolder(computer), "Workbench Test.exe"), args: [`--user-data-dir=${computer.data}`], env: { ...computer.env },
  })
  return { app, window: await app.firstWindow() }
}

export async function runAs(computer: Computer, file: string, args: readonly string[]): Promise<void> {
  await run(file, [...args], { env: { ...computer.env } })
}

/**
 * Removes an installed Workbench without a window and waits until it is gone. The uninstaller starts a copy of
 * itself and ends at once with code 0, so its exit says only that the removal began.
 */
export async function removeSilently(computer: Computer): Promise<void> {
  const uninstaller = join(installedFolder(computer), "Uninstall Workbench Test.exe")
  if (!existsSync(uninstaller)) return
  await runAs(computer, uninstaller, ["/S"])
  await expect.poll(async () => [existsSync(installedFolder(computer)), await installedProgram()], { timeout: 60_000 }).toEqual([false, ""])
}

/** The name Windows lists under installed apps, or nothing. */
export async function installedProgram(): Promise<string> {
  const { stdout } = await powershell("(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object DisplayName -like 'Workbench Test*').DisplayName")
  return stdout.trim()
}

/** A window found by its title and used through the system's own accessibility tree. */
export class NativeWindow {
  readonly #title: string

  constructor(title: string) {
    this.#title = title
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
      "-Action", action, "-Title", this.#title, ...args,
    ], { timeout: 90_000 })
  }
}
