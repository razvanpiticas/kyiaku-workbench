import { createServer, type Server, type Socket } from "node:net"

import { sessionHelloSchema, sessionProofSchema } from "@workbench/contracts"
import { ANSWER_TIMEOUT_MS, createNonce, isProven, prove, receive, send } from "@workbench/helper/conversation"

/** An agent and each of its own helpers start a link of their own. Nothing needs more than a few. */
const MAX_CALLERS = 16

/** What both sides prove to each other. A proof from the helper's conversation never fits. */
export const ATTACH = "attach to the session"

/**
 * Lets in only who knows one session's secret, on a local pipe or socket. Node can't name the other end's account, so a
 * stranger gets a random number and a proof that is useless elsewhere, and nothing about the session.
 */
export class SessionGate {
  /** New for every session, and gone with it. */
  readonly secret = createNonce()
  readonly #server: Server
  readonly #callers = new Set<Socket>()
  readonly #admit: (caller: Socket) => void
  #closed = false

  constructor(admit: (caller: Socket) => void) {
    this.#admit = admit
    this.#server = createServer(socket => void this.#meet(socket))
    this.#server.maxConnections = MAX_CALLERS
  }

  /** Fails when the address is taken. Nobody else may answer under it. */
  async listen(address: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject)
      this.#server.listen(address, resolve)
    })
  }

  /** Ends every conversation at once. */
  async close(): Promise<void> {
    this.#closed = true
    for (const caller of this.#callers) caller.destroy()
    await new Promise<void>(resolve => this.#server.close(() => resolve()))
  }

  async #meet(caller: Socket): Promise<void> {
    this.#callers.add(caller)
    caller.once("close", () => this.#callers.delete(caller))
    caller.setTimeout(ANSWER_TIMEOUT_MS, () => caller.destroy())
    try {
      await this.#check(caller)
    } catch {
      // A stranger, a broken message or a caller that left. None of them gets an answer.
      caller.destroy()
      return
    }
    caller.setTimeout(0)
    if (this.#closed) caller.destroy()
    else this.#admit(caller)
  }

  async #check(caller: Socket): Promise<void> {
    const next = receive(caller)
    const { nonce } = sessionHelloSchema.parse(await next())
    const nonces = { desktop: createNonce(), other: nonce }
    await send(caller, { nonce: nonces.desktop, proof: prove(this.secret, "desktop", nonces, ATTACH) })
    const { proof } = sessionProofSchema.parse(await next())
    if (!isProven(proof, this.secret, "session", nonces, ATTACH)) throw new Error("The caller isn't from this session")
  }
}
