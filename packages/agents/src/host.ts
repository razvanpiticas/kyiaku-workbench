import type { Command, Environment } from "@workbench/programs"

/** Where an agent is and how it runs, before it is asked anything. */
export type AgentCommand = Omit<Command, "args">

export interface ProductServer {
  /** The product's id. The session has a tool server of this name. */
  readonly id: string
  readonly origin: string
}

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
  /** The products' own tool servers. A session reaches them through Workbench, and through nothing in the profile. */
  readonly productServers: readonly ProductServer[]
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
