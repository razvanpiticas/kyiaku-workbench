import type { Command } from "./process.ts"

export type Environment = Readonly<Record<string, string | undefined>>

/** What the adapters need from the program that runs them. */
export interface AgentHost {
  /** Environment of the member's own shell. */
  environment(signal: AbortSignal): Promise<Environment>
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>
  /** Runs a command in a terminal the member sees and answers. Resolves with its exit code. Aborting closes the terminal. */
  terminal(id: string, command: Command, signal: AbortSignal): Promise<number>
  /** Opens a provider page in the member's browser. */
  openExternal(url: string): Promise<void>
  /** Empty folder for checks, so no project settings are read. */
  readonly neutralFolder: string
  /** Private folder for downloads. */
  readonly downloadFolder: string
  readonly version: string
  /** Origins of the product tool servers. A session reaches them through Workbench, and through nothing in the profile. */
  readonly productServers: readonly string[]
}

export interface Platform {
  readonly os: "win32" | "darwin" | "linux"
  readonly arch: "x64" | "arm64"
}

export function currentPlatform(): Platform | undefined {
  const { platform, arch } = process
  if (platform !== "win32" && platform !== "darwin" && platform !== "linux") return undefined
  if (arch !== "x64" && arch !== "arm64") return undefined
  return { os: platform, arch }
}

const OS_NAME: Readonly<Record<Platform["os"], string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" }

export function osName(platform: Platform): string {
  return OS_NAME[platform.os]
}
