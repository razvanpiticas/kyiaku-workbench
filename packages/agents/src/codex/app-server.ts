import { createInterface } from "node:readline"

import { start, stopTree, type Command } from "@workbench/programs"
import { z } from "zod"

const messageSchema = z.object({
  id: z.int().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})

interface Waiting {
  resolve(value: unknown): void
  reject(error: Error): void
}

/** One private `codex app-server` process, spoken to over its standard streams. */
export class CodexAppServer {
  readonly #child
  readonly #replies = new Map<number, Waiting>()
  readonly #notices = new Map<string, Waiting>()
  #lastId = 0
  #ended: Error | undefined

  private constructor(command: Omit<Command, "args">) {
    this.#child = start({ ...command, args: ["app-server"] })
    const { stdout, stderr, stdin } = this.#child
    if (!stdout || !stderr || !stdin) throw new Error("codex app-server started without its streams")
    stderr.resume()
    stdin.on("error", error => this.#end(error))
    createInterface({ input: stdout }).on("line", line => this.#receive(line))
    this.#child.once("error", error => this.#end(error))
    this.#child.once("close", () => this.#end(new Error("codex app-server ended")))
  }

  /** Runs the work against a started server and always stops it afterwards. */
  static async use<T>(
    command: Omit<Command, "args">, version: string, signal: AbortSignal, work: (server: CodexAppServer) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted()
    const server = new CodexAppServer(command)
    try {
      await server.request("initialize", { clientInfo: { name: "workbench", version } }, signal)
      server.#send({ method: "initialized" })
      return await work(server)
    } finally {
      await stopTree(server.#child)
    }
  }

  /** Rejects when the signal aborts, because a server that started may still never answer. */
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    const id = ++this.#lastId
    const reply = this.#wait(this.#replies, id)
    this.#send({ id, method, params })
    return untilAborted(reply, signal)
  }

  /** Resolves with the next notification of this name. Ask before triggering it. */
  notice(method: string): Promise<unknown> {
    return this.#wait(this.#notices, method)
  }

  #wait<Key>(waiting: Map<Key, Waiting>, key: Key): Promise<unknown> {
    if (this.#ended) return Promise.reject(this.#ended)
    return new Promise((resolve, reject) => waiting.set(key, { resolve, reject }))
  }

  #send(message: object): void {
    this.#child.stdin?.write(`${JSON.stringify(message)}\n`)
  }

  #receive(line: string): void {
    const message = messageSchema.safeParse(parse(line))
    if (!message.success) return
    const { id, method, params, result, error } = message.data
    if (method !== undefined) {
      this.#notices.get(method)?.resolve(params)
      this.#notices.delete(method)
      return
    }
    if (id === undefined) return
    const waiting = this.#replies.get(id)
    this.#replies.delete(id)
    if (error === undefined) waiting?.resolve(result)
    else waiting?.reject(new Error("codex app-server refused the request"))
  }

  #end(error: Error): void {
    this.#ended ??= error
    for (const { reject } of [...this.#replies.values(), ...this.#notices.values()]) reject(this.#ended)
    this.#replies.clear()
    this.#notices.clear()
  }
}

/** Rejects as soon as the signal aborts. The work itself goes on. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener("abort", abort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/** Codex may print plain text between protocol lines. Those lines carry no message. */
function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}
