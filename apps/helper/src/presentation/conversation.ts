import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { Socket } from "node:net"

/** One message holds a few fields, so anything longer isn't from Workbench. */
const MAX_MESSAGE = 4096

/** How long either side waits for the other's next message. */
export const ANSWER_TIMEOUT_MS = 5000

/** Which side a proof comes from, so one side's proof never passes for the other's. */
export type Side = "desktop" | "helper" | "session"

export interface Nonces {
  readonly desktop: string
  /** Of the program the desktop talks to. */
  readonly other: string
}

export function createNonce(): string {
  return randomBytes(32).toString("hex")
}

/** Shows that this side holds the secret, for this one conversation and exactly this content. */
export function prove(secret: string, side: Side, nonces: Nonces, content: unknown): string {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(JSON.stringify([side, nonces.desktop, nonces.other, content]))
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

/** Returns a function that waits for the other side's next message. It rejects once the connection ends, or after `most` bytes without one. */
export function receive(socket: Socket, most = MAX_MESSAGE): () => Promise<unknown> {
  // An error also closes the connection, and that is what the waiting side hears.
  socket.on("error", () => undefined)
  return async () => {
    let bytes = Buffer.alloc(0)
    for (;;) {
      bytes = Buffer.concat([bytes, await chunk(socket)])
      const end = bytes.indexOf("\n")
      if (end !== -1) {
        // Whatever follows belongs to whoever reads next.
        if (end + 1 < bytes.length) socket.unshift(bytes.subarray(end + 1))
        return JSON.parse(bytes.toString("utf8", 0, end))
      }
      if (bytes.length > most) throw new Error("The message is too long")
    }
  }
}

function chunk(socket: Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const end = () => {
      socket.off("readable", take)
      socket.off("end", left)
      socket.off("close", left)
    }
    const take = () => {
      const bytes = socket.read() as Buffer | null
      if (bytes === null) return
      end()
      resolve(bytes)
    }
    const left = () => {
      end()
      reject(new Error("The conversation ended early"))
    }
    if (socket.destroyed || socket.readableEnded) {
      left()
      return
    }
    socket.on("readable", take)
    socket.on("end", left)
    socket.on("close", left)
    take()
  })
}
