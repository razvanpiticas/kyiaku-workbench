import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { run, type Completed } from "@workbench/programs"

export const SYSTEM_TIMEOUT_MS = 15_000

/** A program that Windows itself brings, by its own place, so that nothing else of that name is started. */
export function windowsProgram(name: string): string {
  const root = process.env["SystemRoot"]
  if (!root) throw new Error("Windows didn't say where it is installed")
  return join(root, "System32", name)
}

/** Runs a program of the system as the member. `env` adds to the member's own variables. */
export function system(file: string, args: readonly string[], { input, env }: { readonly input?: string, readonly env?: Readonly<Record<string, string>> } = {}): Promise<Completed> {
  return run({ file, args, env: { ...process.env, ...env }, cwd: homedir() }, AbortSignal.timeout(SYSTEM_TIMEOUT_MS), input)
}

export async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false
    throw error
  }
}
