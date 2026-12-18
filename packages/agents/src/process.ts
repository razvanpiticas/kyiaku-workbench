import { execFile, spawn, type ChildProcess } from "node:child_process"

import type { Environment } from "./host.ts"

const MAX_OUTPUT = 1024 * 1024
/** How long output may still arrive after a program ended. */
const DRAIN_MS = 1000
/** The only characters Workbench itself passes to a Windows command shim. */
const SHIM_ARGUMENT = /^[\w@./:=-]+$/

export interface Command {
  readonly file: string
  readonly args: readonly string[]
  /** The name the program sees as its own, when that isn't its file. */
  readonly argv0?: string
  readonly env: Environment
  readonly cwd: string
}

export interface Completed {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Starts a program without a shell, as the head of a process tree Workbench can stop. Its "close" always follows its end. */
export function start(command: Command): ChildProcess {
  const child = launch(command)
  child.once("exit", () => {
    // A program it left in the background can keep the output open for as long as it runs.
    const drained = setTimeout(() => {
      child.stdout?.destroy()
      child.stderr?.destroy()
    }, DRAIN_MS)
    child.once("close", () => clearTimeout(drained))
  })
  return child
}

function launch(command: Command): ChildProcess {
  const options = {
    env: { ...command.env },
    cwd: command.cwd,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: "pipe" as const,
  }
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command.file)) {
    return spawn(command.file, [...command.args], { ...options, argv0: command.argv0 })
  }
  // npm installs agents as .cmd files, which only cmd.exe can start.
  for (const arg of command.args) {
    if (!SHIM_ARGUMENT.test(arg)) throw new Error(`Unsafe argument for ${command.file}`)
  }
  if (command.file.includes("\"") || command.file.includes("%")) throw new Error("Unsafe command path")
  const shell = command.env["ComSpec"] ?? command.env["COMSPEC"] ?? "cmd.exe"
  return spawn(shell, ["/d", "/s", "/c", `""${command.file}" ${command.args.join(" ")}"`], {
    ...options,
    windowsVerbatimArguments: true,
  })
}

/** Ends only the tree this process started. */
export async function stopTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()))
  if (process.platform === "win32") {
    await new Promise<void>(resolve => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => resolve()))
  } else {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
  }
  await exited
}

/** Runs a program to the end. Aborting stops its whole tree before the promise rejects. */
export async function run(command: Command, signal: AbortSignal): Promise<Completed> {
  signal.throwIfAborted()
  const child = start(command)
  const stdout = collect(child, "stdout")
  const stderr = collect(child, "stderr")
  child.stdin?.end()
  const abort = () => void stopTree(child)
  signal.addEventListener("abort", abort, { once: true })
  try {
    const code = await new Promise<number>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", exit => resolve(exit ?? -1))
    })
    signal.throwIfAborted()
    return { code, stdout: stdout(), stderr: stderr() }
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

function collect(child: ChildProcess, name: "stdout" | "stderr"): () => string {
  const chunks: Buffer[] = []
  let size = 0
  child[name]?.on("data", (chunk: Buffer) => {
    size += chunk.length
    if (size <= MAX_OUTPUT) chunks.push(chunk)
  })
  return () => Buffer.concat(chunks).toString("utf8")
}
