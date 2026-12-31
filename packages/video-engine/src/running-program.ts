import type { ChildProcess } from "node:child_process"
import { PassThrough, type Readable } from "node:stream"

import { start, stopTree } from "@workbench/programs"

import { ProgramFailed } from "./run-program.ts"

const MAX_REASON = 2000

interface ProgramCommand {
  readonly file: string
  readonly args: readonly string[]
  /** Where it runs. */
  readonly folder: string
  /** Lets every other program go first. */
  readonly givesWay?: boolean
}

/** A program that takes or gives bytes while it works. Aborting stops it. */
export class RunningProgram {
  readonly #child: ChildProcess
  #log = ""
  /** Resolves when it ended well. Rejects with the end of what it said when it didn't, and with the reason of an abort. */
  readonly ended: Promise<void>

  constructor({ file, args, folder, givesWay = false }: ProgramCommand, signal: AbortSignal) {
    signal.throwIfAborted()
    const child = start({ file, args, cwd: folder, env: process.env, endsWithUs: true, ...givesWay && { givesWay } })
    this.#child = child
    child.stderr?.on("data", (text: Buffer) => { this.#log = (this.#log + text.toString("utf8")).slice(-MAX_REASON) })
    // Its exit says what happened. A pipe that broke says only that it did.
    child.stdin?.on("error", () => undefined)
    const stop = () => void end(child)
    signal.addEventListener("abort", stop, { once: true })
    this.ended = new Promise<void>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", code => {
        if (code === 0 && !signal.aborted) resolve()
        else reject(signal.aborted ? asError(signal.reason) : new ProgramFailed(`${file} ended with ${code}: ${this.#log}`))
      })
    }).finally(() => signal.removeEventListener("abort", stop))
    // Whoever waits for it hears of a fault. Until then it is nobody's.
    this.ended.catch(() => undefined)
  }

  /** For whoever takes every piece at once. Whoever is slower loses the end of it, and takes `outputInPieces`. */
  get output(): Pick<Readable, "on"> {
    return this.#output
  }

  /** The end of the program's diagnostics, including measurements it prints on completion. */
  get report(): string {
    return this.#log
  }

  get #output(): Readable {
    if (!this.#child.stdout) throw new Error("This program has no output")
    return this.#child.stdout
  }

  /**
   * The same for whoever takes it piece by piece, and is slower than the program. `start` lets go of an output that is still open a
   * second after its program ended, so whatever is left is taken in as soon as it ends.
   */
  outputInPieces(): AsyncIterableIterator<Buffer> {
    const output = this.#output
    const held = new PassThrough()
    output.pipe(held)
    this.#child.once("exit", () => output.unpipe(held).on("data", (piece: Buffer) => held.write(piece)).resume())
    void this.ended.catch(() => undefined).then(() => held.end())
    return held[Symbol.asyncIterator]() as AsyncIterableIterator<Buffer>
  }

  /** Resolves when it may be given more. */
  async give(bytes: Uint8Array): Promise<void> {
    const written = new Promise<void>(resolve => this.#child.stdin?.write(bytes, () => resolve()))
    await Promise.race([written, this.ended])
  }

  /** Says that nothing more comes, and resolves when it ended. */
  async finish(): Promise<void> {
    this.#child.stdin?.end()
    await this.ended
  }

  async stop(): Promise<void> {
    await end(this.#child)
  }
}

/** Resolves once the program is gone. None of these starts one of its own, so on Windows it alone is ended: to end a tree, another program has to be started there, which takes 0.3 s. */
async function end(child: ChildProcess): Promise<void> {
  if (process.platform !== "win32") {
    await stopTree(child)
    return
  }
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>(resolve => child.once("exit", () => resolve()))
  child.kill()
  await gone
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason))
}
