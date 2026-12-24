import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process"
import { constants, setPriority } from "node:os"
import type { Writable } from "node:stream"

import { readVariable, type Environment } from "./environment.ts"

const MAX_OUTPUT = 1024 * 1024
/** How long output may still arrive after a program ended. */
const DRAIN_MS = 1000
/** Arguments that a Windows command shim reads unchanged without quotes. */
const PLAIN_ARGUMENT = /^[\w@./:=#-]+$/
/** What cmd.exe reads even inside quotes, or what would end them. */
const UNQUOTABLE = /["%\r\n]|\\$/
/**
 * Becomes the program, and leaves a watch in its process group. The watch reads a pipe that only this process holds: a
 * line means that the program ended by itself, and an end without one that this process is gone, however it went.
 */
const WATCHED = "{ read -r ended || kill -KILL 0; } <&3 >/dev/null 2>&1 & exec \"$@\" 3<&-"

/** Starts a program a little below the others. Linux keeps that for everything the program starts. */
const GIVING_WAY = ["nice", "-n", "10"] as const

export interface Command {
  readonly file: string
  readonly args: readonly string[]
  /** The name the program sees as its own, when that isn't its file. */
  readonly argv0?: string
  /**
   * Ends the program and its tree also when Workbench is killed. Elsewhere than on Windows the others go on until they
   * are done. Windows ends every program that Workbench started, but not one behind a command file.
   */
  readonly endsWithUs?: true
  /** Lets every other program go first where the processor is short. A command file on Windows gives way without what it starts. */
  readonly givesWay?: true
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
  const child = launch(command.givesWay && process.platform !== "win32" ? behindOthers(command) : command)
  if (command.givesWay && process.platform === "win32") child.once("spawn", () => { giveWay(child) })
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

function behindOthers(command: Command): Command {
  const [file, ...args] = GIVING_WAY
  return { ...command, file, args: [...args, command.file, ...command.args] }
}

function giveWay({ pid }: ChildProcess): void {
  if (pid === undefined) return
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // It ended already.
  }
}

function launch(command: Command): ChildProcess {
  const options = {
    env: { ...command.env },
    cwd: command.cwd,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: "pipe" as const,
  }
  if (command.endsWithUs && process.platform !== "win32") return launchWatched(command, options)
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command.file)) {
    return spawn(command.file, [...command.args], { ...options, argv0: command.argv0 })
  }
  const { file, args } = windowsShell(command)
  return spawn(file, [args], { ...options, windowsVerbatimArguments: true })
}

function launchWatched({ file, args }: Command, options: SpawnOptions): ChildProcess {
  const child = spawn("/bin/sh", ["-c", WATCHED, "sh", file, ...args], { ...options, stdio: ["pipe", "pipe", "pipe", "pipe"] })
  const watch = child.stdio[3] as Writable
  // The watch is gone already when the whole tree was stopped.
  watch.on("error", () => undefined)
  child.once("exit", () => watch.end("\n"))
  return child
}

/** How cmd.exe starts a program. npm installs agents as .cmd files, which nothing else can start. */
export function windowsShell({ file, args, env }: Command): { readonly file: string, readonly args: string } {
  return inCmd(file, env, args.map(cmdQuoted))
}

/**
 * The one line that Windows gives a program as its arguments, ending with what the member typed. `line` has that as it
 * arrived, and without it every argument is written out again.
 */
export function windowsLine({ file, args, env }: Omit<Command, "cwd">, typed: { readonly args: readonly string[], readonly line?: string | undefined }): { readonly file: string, readonly args: string } {
  if (!/\.(cmd|bat)$/i.test(file)) {
    return { file, args: [...args.map(windowsQuoted), ...typed.line === undefined ? typed.args.map(windowsQuoted) : [typed.line]].join(" ") }
  }
  return inCmd(file, env, [...args.map(cmdQuoted), ...typed.line === undefined ? typed.args.map(cmdQuoted) : [typed.line]])
}

function cmdQuoted(arg: string): string {
  if (PLAIN_ARGUMENT.test(arg)) return arg
  if (arg === "" || UNQUOTABLE.test(arg)) throw new Error("Unsafe argument for a command file")
  return `"${arg}"`
}

function inCmd(file: string, env: Environment, words: readonly string[]): { readonly file: string, readonly args: string } {
  if (file.includes("\"") || file.includes("%")) throw new Error("Unsafe command path")
  return {
    file: readVariable(env, "ComSpec") ?? "cmd.exe",
    args: `/d /v:off /s /c "${[`"${file}"`, ...words].join(" ")}"`,
  }
}

/** Writes one argument so that a Windows program reads it unchanged. */
function windowsQuoted(arg: string): string {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1")}"`
}

/**
 * Starts a program that goes on after Workbench ended, and resolves once it is done itself. Nothing it prints is read.
 * Windows ends every program that Workbench started, and spares what those start. A detached one would open a window there.
 */
export async function runApart(command: Command): Promise<void> {
  const options = { env: { ...command.env }, cwd: command.cwd, stdio: "ignore" as const, windowsHide: true }
  const shell = process.platform === "win32" ? windowsShell(command) : undefined
  const child = shell
    ? spawn(shell.file, [shell.args], { ...options, windowsVerbatimArguments: true })
    : spawn(command.file, [...command.args], { ...options, detached: true })
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", () => resolve())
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

/** Runs a program to the end, after giving it the input, and keeps the last part of what it said. Aborting stops its whole tree before the promise rejects. */
export async function run(command: Command, signal: AbortSignal, input = ""): Promise<Completed> {
  signal.throwIfAborted()
  const child = start(command)
  const stdout = collect(child, "stdout")
  const stderr = collect(child, "stderr")
  // A program that ends without reading its input isn't a failure of its own. Its exit code says what happened.
  child.stdin?.on("error", () => undefined).end(input)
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
    chunks.push(chunk)
    while (size > MAX_OUTPUT && chunks.length > 1) size -= chunks.shift()?.length ?? 0
  })
  return () => Buffer.concat(chunks).toString("utf8")
}
