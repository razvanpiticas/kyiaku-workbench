import { start, stopTree } from "@workbench/programs"

export interface Ran {
  readonly output: Buffer
  /** What the program says about its work, apart from its result. */
  readonly log: string
}

export interface Program {
  readonly file: string
  readonly args: readonly string[]
  /** Where it runs. */
  readonly folder: string
  readonly input?: readonly Uint8Array[]
}

const MAX_REASON = 2000

/** The program ran and didn't manage. Its message is the end of what it said. */
export class ProgramFailed extends Error {}

/** Runs a program to its end. One that fails is an error with the end of its log. A signal ends its whole tree first. */
export async function runProgram({ file, args, folder, input = [] }: Program, signal: AbortSignal): Promise<Ran> {
  signal.throwIfAborted()
  const child = start({ file, args, env: process.env, cwd: folder, endsWithUs: true })
  const abort = () => void stopTree(child)
  signal.addEventListener("abort", abort, { once: true })
  const pieces: Buffer[] = []
  let log = ""
  child.stdout?.on("data", (piece: Buffer) => pieces.push(piece))
  child.stderr?.setEncoding("utf8").on("data", (text: string) => { log += text })
  // A program that ends before it read everything says why in its log.
  child.stdin?.on("error", () => undefined)
  for (const piece of input) child.stdin?.write(piece)
  child.stdin?.end()
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", resolve)
    })
    signal.throwIfAborted()
    if (code !== 0) throw new ProgramFailed(`${file} ended with ${code}: ${log.slice(-MAX_REASON)}`)
    return { output: Buffer.concat(pieces), log }
  } finally {
    signal.removeEventListener("abort", abort)
  }
}
