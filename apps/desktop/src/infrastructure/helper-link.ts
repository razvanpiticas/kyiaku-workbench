import { once } from "node:events"
import { connect, type Socket } from "node:net"

import { helperChallengeSchema, helperReplySchema, HELPER_PROTOCOL, HELPER_REQUEST, type Enrolment, type HelperRequest } from "@workbench/contracts"
import { ANSWER_TIMEOUT_MS, createNonce, isProven, prove, receive, send } from "@workbench/helper/conversation"
import type { HelperFolder } from "@workbench/helper/folder"

import type { HelperAnswer, HelperLink } from "../application/presence.ts"
import { PlainError } from "./safe-cause.ts"

const END_TIMEOUT_MS = 10_000
/** A helper that can't be asked any more ends by itself at its next check-in, every 30 seconds. */
const UNASKED_END_TIMEOUT_MS = 40_000
const END_POLL_MS = 50

/** Talks to the helper on its local pipe or socket. */
export class LocalHelperLink implements HelperLink {
  readonly #folder: HelperFolder

  constructor(folder: HelperFolder) {
    this.#folder = folder
  }

  async open(deviceId: string): Promise<void> {
    // A helper that already runs knows the present secret.
    if (await this.#folder.enrolment() === undefined) await this.#folder.enrol(deviceId)
  }

  async ask(request: HelperRequest, signal: AbortSignal): Promise<HelperAnswer> {
    const enrolment = await this.#folder.enrolment()
    if (!enrolment) return { contact: "absent" }
    const limit = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)])
    const socket = connect(this.#folder.address(enrolment))
    try {
      await once(socket, "connect", { signal: limit })
    } catch (error) {
      socket.destroy()
      return { contact: isNobody(error) ? "absent" : "silent" }
    }
    const abort = () => socket.destroy()
    limit.addEventListener("abort", abort, { once: true })
    try {
      return await converse(socket, enrolment, request)
    } catch {
      // It left, took too long or couldn't prove who it is. Either way nobody trustworthy answered.
      return { contact: "silent" }
    } finally {
      limit.removeEventListener("abort", abort)
      socket.destroy()
    }
  }

  lastCheckIn(): Promise<Date | undefined> {
    return this.#folder.lastCheckIn()
  }

  end(): Promise<void> {
    return this.#endUntil(async () => !await this.#folder.isHeld())
  }

  close(): Promise<void> {
    return this.#endUntil(() => this.#folder.forget())
  }

  async #endUntil(ended: () => Promise<boolean>): Promise<void> {
    const until = Date.now() + (await this.#folder.enrolment() ? END_TIMEOUT_MS : UNASKED_END_TIMEOUT_MS)
    while (!await ended()) {
      if (Date.now() > until) throw new PlainError("The helper didn't end")
      // It may have started listening only after it was asked the first time.
      await this.ask(HELPER_REQUEST.stop, AbortSignal.timeout(ANSWER_TIMEOUT_MS))
      await new Promise(resolve => setTimeout(resolve, END_POLL_MS))
    }
  }
}

async function converse(socket: Socket, { secret, deviceId }: Enrolment, request: HelperRequest): Promise<HelperAnswer> {
  const next = receive(socket)
  const nonce = createNonce()
  await send(socket, { protocol: HELPER_PROTOCOL, nonce })
  const nonces = { desktop: nonce, other: helperChallengeSchema.parse(await next()).nonce }
  await send(socket, { request, proof: prove(secret, "desktop", nonces, request) })
  const { status, proof } = helperReplySchema.parse(await next())
  if (!isProven(proof, secret, "helper", nonces, status)) throw new Error("The answer isn't from this member's helper")
  if (status.id !== deviceId) throw new Error("The helper belongs to another device")
  return { contact: "answered", status }
}

function isNobody(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ECONNREFUSED")
}
