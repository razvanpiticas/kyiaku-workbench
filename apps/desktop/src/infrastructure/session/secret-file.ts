import { existsSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import type { Socket } from "node:net"
import { dirname } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"

/** An agent that starts itself again may be faster than the window, which puts the file back once the old link is gone. */
const WAIT_MS = 10_000
const POLL_MS = 50

/** Hands one session's secret to its agent's link in a file that is there only while nobody is connected. */
export class SecretFile {
  readonly #file: string
  readonly #secret: string
  readonly #failed: (error: unknown) => void
  readonly #connected = new Set<Socket>()
  /** False for an agent that gets the secret in another way, so it never stands on the disk for it. */
  #offered = false
  #closed = false
  /** One step at a time, so a fast change never leaves the file in the state before it. */
  #last: Promise<void> = Promise.resolve()

  constructor(file: string, secret: string, failed: (error: unknown) => void) {
    this.#file = file
    this.#secret = secret
    this.#failed = failed
  }

  async offer(): Promise<string> {
    this.#offered = true
    await this.#settle()
    return this.#file
  }

  /** Takes the file away while this caller is connected. */
  follow(caller: Socket): void {
    this.#connected.add(caller)
    this.#settle().catch(this.#failed)
    caller.once("close", () => {
      this.#connected.delete(caller)
      this.#settle().catch(this.#failed)
    })
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.#settle()
  }

  #settle(): Promise<void> {
    const step = this.#last.then(() => {
      if (!this.#offered) return undefined
      return this.#closed || this.#connected.size > 0 ? rm(this.#file, { force: true }) : writeWhole(this.#file, this.#secret)
    })
    this.#last = step.catch(() => undefined)
    return step
  }
}

/** Waits for the secret. It rejects at once when the session is over, because its whole folder is gone then. */
export async function awaitSecret(file: string): Promise<string> {
  const until = Date.now() + WAIT_MS
  for (;;) {
    try {
      return await readFile(file, "utf8")
    } catch (error) {
      if (Date.now() > until || !existsSync(dirname(file))) throw error
      await new Promise(resolve => setTimeout(resolve, POLL_MS))
    }
  }
}
