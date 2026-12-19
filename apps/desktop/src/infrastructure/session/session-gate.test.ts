import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createNonce, prove, receive, send, type Side } from "@workbench/helper/conversation"
import { afterEach, beforeEach, expect, test } from "vitest"

import { ATTACH, SessionGate } from "./session-gate.ts"

let folder: string
let address: string
let gate: SessionGate
let admitted: Socket[]

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-gate-"))
  address = process.platform === "win32" ? `\\\\.\\pipe\\workbench-test-${createNonce()}` : join(folder, "s.sock")
  admitted = []
  gate = new SessionGate(caller => admitted.push(caller))
  await gate.listen(address)
})
afterEach(async () => {
  await gate.close()
  await rm(folder, { recursive: true, force: true })
})

interface Attempt { readonly secret?: string, readonly side?: Side, readonly content?: string, readonly after?: string }

/** Introduces itself the way the real link does, unless the test changes something. */
async function call({ secret = gate.secret, side = "session", content = ATTACH, after = "" }: Attempt = {}) {
  const socket = connect(address)
  const next = receive(socket)
  await once(socket, "connect")
  const nonce = createNonce()
  await send(socket, { protocol: 1, nonce })
  const challenge = await next() as { nonce: string, proof: string }
  const nonces = { desktop: challenge.nonce, other: nonce }
  const proof = prove(secret, side, nonces, content)
  socket.write(`${JSON.stringify({ proof })}\n${after}`)
  return { socket, next, nonces, challenge, proof }
}
const closed = (socket: Socket) => socket.destroyed || once(socket, "close")

test("a caller that knows the secret gets in, and everything it said after the proof is still there", async () => {
  const { socket, challenge, nonces } = await call({ after: "first message\n" })
  expect(challenge.proof).toBe(prove(gate.secret, "desktop", nonces, ATTACH))
  await expect.poll(() => admitted.length).toBe(1)
  const [caller] = admitted
  const heard = new Promise(resolve => caller?.once("data", data => resolve(String(data))))
  expect(await heard).toBe("first message\n")
  caller?.write("answer")
  socket.resume()
  expect(socket.destroyed).toBe(false)
})

test.each<[string, Attempt]>([
  ["a guessed secret", { secret: "0".repeat(64) }],
  ["the window's own proof sent back", { side: "desktop" }],
  ["a proof made for the helper", { side: "helper", content: "status" }],
])("%s opens nothing", async (_what, attempt) => {
  const { socket } = await call(attempt)
  await closed(socket)
  expect(admitted).toEqual([])
})

test("a proof counts for one conversation only", async () => {
  const { proof } = await call()
  await expect.poll(() => admitted.length).toBe(1)
  const again = connect(address)
  await once(again, "connect")
  again.resume()
  again.write(`${JSON.stringify({ protocol: 1, nonce: createNonce() })}\n${JSON.stringify({ proof })}\n`)
  await closed(again)
  expect(admitted).toHaveLength(1)
})

test.each(["not json\n", `${JSON.stringify({ protocol: 2, nonce: "1".repeat(64) })}\n`, "x".repeat(10_000)])("a broken greeting ends without a word", async message => {
  const socket = connect(address)
  let heard = ""
  socket.on("data", data => { heard += String(data) })
  socket.on("error", () => undefined)
  socket.write(message)
  await closed(socket)
  expect(heard).toBe("")
  expect(admitted).toEqual([])
})

test("closing cuts off everyone, and nobody gets in afterwards", async () => {
  const { socket } = await call()
  await expect.poll(() => admitted.length).toBe(1)
  socket.resume()
  const left = closed(socket)
  await gate.close()
  await left
  const late = connect(address)
  await expect(once(late, "connect")).rejects.toThrow()
})
