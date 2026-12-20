import { once } from "node:events"
import { createReadStream } from "node:fs"
import { connect, type Socket } from "node:net"

import { SESSION_FILE_VARIABLE, SESSION_PROTOCOL, sessionChallengeSchema } from "@workbench/contracts"
import { ANSWER_TIMEOUT_MS, createNonce, isProven, prove, receive, send } from "@workbench/helper/conversation"

import { awaitSecret } from "./secret-file.ts"
import { ATTACH } from "./session-gate.ts"

const ENDED = "The Workbench session of this agent has ended"

/**
 * The program an agent starts as its tool server. It proves to the window that it belongs to the running session, and then
 * only passes bytes on. It ends with the agent or with the session, whichever comes first.
 */
export async function relaySession(address: string | undefined, variable: string | undefined): Promise<void> {
  const secret = await ownSecret(variable)
  if (address === undefined || !secret) throw new Error("This program belongs to an agent that Workbench started")
  const socket = connect(address)
  const limit = AbortSignal.timeout(ANSWER_TIMEOUT_MS)
  const giveUp = () => socket.destroy()
  limit.addEventListener("abort", giveUp, { once: true })
  try {
    await once(socket, "connect")
    await introduce(socket, secret)
  } catch {
    throw new Error(ENDED)
  } finally {
    limit.removeEventListener("abort", giveUp)
  }
  // Electron replaces the standard input of a Windows program with an empty one. The real one is still there.
  createReadStream("", { fd: 0 }).pipe(socket)
  socket.pipe(process.stdout)
  await once(socket, "close")
}

/** The secret stands in a file that the agent's settings name, or in the variable of this link. */
async function ownSecret(variable: string | undefined): Promise<string | undefined> {
  const file = process.env[SESSION_FILE_VARIABLE]
  if (file === undefined) return variable === undefined ? undefined : process.env[variable]
  try {
    return await awaitSecret(file)
  } catch {
    throw new Error(ENDED)
  }
}

async function introduce(socket: Socket, secret: string): Promise<void> {
  const next = receive(socket)
  const nonce = createNonce()
  await send(socket, { protocol: SESSION_PROTOCOL, nonce })
  const challenge = sessionChallengeSchema.parse(await next())
  const nonces = { desktop: challenge.nonce, other: nonce }
  // Nothing from the agent may reach a program that only pretends to be the window.
  if (!isProven(challenge.proof, secret, "desktop", nonces, ATTACH)) throw new Error("Nobody trustworthy answered")
  await send(socket, { proof: prove(secret, "session", nonces, ATTACH) })
}
