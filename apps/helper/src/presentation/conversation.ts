import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { Socket } from "node:net"

/** One message holds a few fields, so anything longer isn't from Workbench. */
const MAX_MESSAGE = 4096

/** How long either side waits for the other's next message. */
export const ANSWER_TIMEOUT_MS = 5000

/** Which side a proof comes from, so one side's proof never passes for the other's. */
export type Side = "desktop" | "helper"

export interface Nonces {
  readonly desktop: string
  readonly helper: string
}

export function createNonce(): string {
  return randomBytes(32).toString("hex")
}

/** Shows that this side holds the secret, for this one conversation and exactly this content. */
export function prove(secret: string, side: Side, nonces: Nonces, content: unknown): string {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(JSON.stringify([side, nonces.desktop, nonces.helper, content]))
    .digest("hex")
}

export function isProven(proof: string, secret: string, side: Side, nonces: Nonces, content: unknown): boolean {
  return timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(prove(secret, side, nonces, content), "hex"))
}

export function send(socket: Socket, message: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(`${JSON.stringify(message)}\n`, error => error ? reject(error) : resolve())
  })
}

/** Returns a function that waits for the other side's next message. It rejects once the connection ends. */
export function receive(socket: Socket): () => Promise<unknown> {
  const messages = read(socket)
  return async () => {
    const { value, done } = await messages.next()
    if (done) throw new Error("The conversation ended early")
    return value
  }
}

async function* read(socket: Socket): AsyncGenerator<unknown, undefined> {
  socket.setEncoding("utf8")
  let text = ""
  for await (const chunk of socket) {
    text += String(chunk)
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n")) {
      yield JSON.parse(text.slice(0, end))
      text = text.slice(end + 1)
    }
    if (text.length > MAX_MESSAGE) throw new Error("The message is too long")
  }
  return undefined
}
