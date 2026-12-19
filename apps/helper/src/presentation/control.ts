import { createServer, type Server, type Socket } from "node:net"

import { HELPER_REQUEST, helperHelloSchema, helperRequestSchema, type HelperReply, type HelperRequest } from "@workbench/contracts"

import type { Presence } from "../application/presence.ts"
import { ANSWER_TIMEOUT_MS, createNonce, isProven, prove, receive, send } from "./conversation.ts"

/** The desktop holds one conversation at a time. */
const MAX_CONVERSATIONS = 8

interface ControlDependencies {
  readonly secret: string
  readonly presence: Presence
  /** Called after the desktop received the answer to its stop request. */
  readonly stop: () => void
}

/**
 * Answers the desktop on a local pipe or socket. Node can't name the other end's account, so a caller learns
 * nothing but a random number until it proved that it can read this member's enrolment.
 */
export class Control {
  readonly #deps: ControlDependencies
  readonly #server: Server

  constructor(deps: ControlDependencies) {
    this.#deps = deps
    this.#server = createServer(socket => void this.#converse(socket))
    this.#server.maxConnections = MAX_CONVERSATIONS
  }

  /** Fails when the address is taken. Nobody else may answer under it. */
  async listen(address: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject)
      this.#server.listen(address, resolve)
    })
  }

  close(): void {
    this.#server.close()
  }

  async #converse(socket: Socket): Promise<void> {
    socket.setTimeout(ANSWER_TIMEOUT_MS, () => socket.destroy())
    let asked: HelperRequest | undefined
    try {
      asked = await this.#answer(socket)
    } catch {
      // A stranger, a broken message or a caller that left. None of them gets an answer.
    } finally {
      socket.destroy()
    }
    if (asked === HELPER_REQUEST.stop) this.#deps.stop()
  }

  async #answer(socket: Socket): Promise<HelperRequest> {
    const { secret, presence } = this.#deps
    const next = receive(socket)
    const hello = helperHelloSchema.parse(await next())
    const nonces = { desktop: hello.nonce, helper: createNonce() }
    await send(socket, { nonce: nonces.helper })
    const { request, proof } = helperRequestSchema.parse(await next())
    if (!isProven(proof, secret, "desktop", nonces, request)) throw new Error("The caller isn't this member's Workbench")
    const status = await presence.checkIn()
    const reply: HelperReply = { status, proof: prove(secret, "helper", nonces, status) }
    await send(socket, reply)
    await new Promise<void>(resolve => socket.end(resolve))
    return request
  }
}
