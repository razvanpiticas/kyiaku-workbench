import type { Environment } from "./host.ts"
import { run, type Completed } from "./process.ts"

/** Runs one command in Windows PowerShell. Values reach it as variables of its environment, never as code. */
export function powershell(command: string, { env, cwd }: { readonly env: Environment, readonly cwd: string }, signal: AbortSignal): Promise<Completed> {
  // A PowerShell 7 module path would stop Windows PowerShell from loading its own commands.
  const usable = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"))
  return run({ file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], env: usable, cwd }, signal)
}
