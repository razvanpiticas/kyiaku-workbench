import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer, connect, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Enrolment } from "@workbench/contracts"
import { runHelper } from "@workbench/helper"
import { createNonce, prove, receive, send } from "@workbench/helper/conversation"
import { HelperFolder } from "@workbench/helper/folder"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { LocalHelperLink } from "./helper-link.ts"
import { WakeFile } from "./routines/wake-file.ts"

// The real helper on a real pipe or socket. Only its process is this one.
const DEVICE = "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11"
const signal = new AbortController().signal
const CHECK_IN_INTERVAL_MS = 30_000
let data: string
let folder: HelperFolder
let link: LocalHelperLink
let running: Promise<void>[]

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), "workbench-helper-"))
  folder = new HelperFolder(data)
  link = new LocalHelperLink(folder)
  running = []
})
afterEach(async () => {
  await link.ask("stop", signal)
  // A helper that was closed while it started may have ended with an error.
  await Promise.allSettled(running)
  await rm(data, { recursive: true, force: true, maxRetries: 5 })
})

function startHelper(): Promise<void> {
  const helper = runHelper({
    command: "run", version: "0.1.0", data: () => data, write: () => Promise.reject(new Error("The helper prints nothing")),
    // Stands in for Workbench without its window: says that it was started and goes on for a while.
    background: own => ({ file: process.execPath, args: ["-e", "require('node:fs').appendFileSync(process.argv[1], process.pid + ' '); setTimeout(() => {}, 60_000)", join(own, "started")] }),
  })
  running.push(helper)
  return helper
}

async function available() {
  await expect.poll(async () => (await link.ask("status", signal)).contact).toBe("answered")
}

async function enrolment(): Promise<Enrolment> {
  const found = await folder.enrolment()
  if (!found) throw new Error("No enrolment")
  return found
}

test("without consent there is nobody to ask and nothing to run", async () => {
  expect(await link.ask("status", signal)).toEqual({ contact: "absent" })
  await startHelper()
  expect(await readdir(data)).toEqual([])
})

test("the helper answers its own desktop, stays alone and ends on request", async () => {
  await link.open(DEVICE)
  expect(await link.ask("status", signal)).toEqual({ contact: "absent" })
  const helper = startHelper()
  await available()
  expect(await link.ask("status", signal)).toMatchObject({ contact: "answered", status: { id: DEVICE, protocol: 1, version: "0.1.0" } })
  expect(await link.lastCheckIn()).toBeInstanceOf(Date)

  // A second one finds the lock taken and ends. The first still answers.
  await startHelper()
  expect(await link.ask("status", signal)).toMatchObject({ contact: "answered" })
  // Opening the line again keeps the secret the running helper knows.
  await link.open(DEVICE)
  expect(await link.ask("stop", signal)).toMatchObject({ contact: "answered" })
  await helper
  await link.close()
  expect(await readdir(data)).toEqual([])
})

test("closing ends a helper that is only starting", async () => {
  await link.open(DEVICE)
  for (const wait of [0, 1, 5, 20]) {
    const helper = startHelper().catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, wait))
    await link.close()
    await helper
    expect(await readdir(data)).toEqual([])
    await link.open(DEVICE)
  }
})

test.each(["", "{}", "{ broken", JSON.stringify({ deviceId: DEVICE, secret: "short" })])("a damaged enrolment counts as none: %j", async content => {
  await link.open(DEVICE)
  await writeFile(join(data, "helper", "enrolment.json"), content)
  expect(await link.ask("status", signal)).toEqual({ contact: "absent" })
  await startHelper()
  await link.close()
  expect(await readdir(data)).toEqual([])

  await link.open(DEVICE)
  await writeFile(join(data, "helper", "enrolment.json"), content)
  await link.open(DEVICE)
  void startHelper()
  await available()
  await link.ask("stop", signal)
})

test("a helper whose enrolment was damaged ends by itself, so turning it off still works", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  try {
    await link.open(DEVICE)
    const helper = startHelper()
    await available()
    await writeFile(join(data, "helper", "enrolment.json"), "")
    expect(await link.ask("stop", signal)).toEqual({ contact: "absent" })
    const closing = link.close()
    vi.advanceTimersByTime(CHECK_IN_INTERVAL_MS)
    await expect(helper).rejects.toThrow("enrolment is gone")
    await closing
    expect(await readdir(data)).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

test.runIf(process.platform !== "win32")("only the member can open the folder and the secret", async () => {
  await link.open(DEVICE)
  expect((await stat(join(data, "helper"))).mode & 0o777).toBe(0o700)
  expect((await stat(join(data, "helper", "enrolment.json"))).mode & 0o777).toBe(0o600)
})

test("a caller without the secret learns a random number and nothing else", async () => {
  await link.open(DEVICE)
  const helper = startHelper()
  await available()
  const address = folder.address(await enrolment())

  const quiet = connect(address)
  const heard: string[] = []
  quiet.on("data", chunk => heard.push(String(chunk)))
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(heard).toEqual([])
  quiet.destroy()

  const stranger = connect(address)
  const next = receive(stranger)
  const desktop = createNonce()
  await send(stranger, { protocol: 1, nonce: desktop })
  const { nonce } = await next() as { nonce: string }
  expect(nonce).toMatch(/^[0-9a-f]{64}$/)
  await send(stranger, { request: "stop", proof: prove("0".repeat(64), "desktop", { desktop, other: nonce }, "stop") })
  await expect(next()).rejects.toThrow()

  // A proof made for one request doesn't carry another.
  const changed = connect(address)
  const answer = receive(changed)
  await send(changed, { protocol: 1, nonce: desktop })
  const challenge = await answer() as { nonce: string }
  await send(changed, { request: "stop", proof: prove((await enrolment()).secret, "desktop", { desktop, other: challenge.nonce }, "status") })
  await expect(answer()).rejects.toThrow()

  for (const message of ["not json\n", `${JSON.stringify({ protocol: 2, nonce: desktop })}\n`, "x".repeat(10_000)]) {
    const broken = connect(address)
    broken.on("error", () => undefined)
    broken.write(message)
    await new Promise(resolve => broken.once("close", resolve))
  }
  expect(await link.ask("status", signal)).toMatchObject({ contact: "answered" })
  await link.ask("stop", signal)
  await helper
})

test("somebody else at the helper's address is never believed", async () => {
  await link.open(DEVICE)
  const impostor: Server = createServer(socket => {
    const next = receive(socket)
    void (async () => {
      await next()
      await send(socket, { nonce: createNonce() })
      await next()
      await send(socket, { status: { id: DEVICE, protocol: 1, version: "0.1.0", lastSeenUtc: new Date().toISOString() }, proof: "0".repeat(64) })
    })().catch(() => undefined)
  })
  const address = folder.address(await enrolment())
  await new Promise<void>(resolve => impostor.listen(address, resolve))
  expect(await link.ask("status", signal)).toEqual({ contact: "silent" })
  // On Windows the taken name stops the helper. Elsewhere only the member can put a file there at all.
  if (process.platform === "win32") await expect(startHelper()).rejects.toThrow("EADDRINUSE")
  running.length = 0
  await new Promise(resolve => impostor.close(resolve))
})

test("the helper starts Workbench at the time that Workbench left, and that goes on when the helper ends", async () => {
  const started = async () => (await readFile(join(data, "started"), "utf8").catch(() => "")).split(" ").filter(Boolean).map(Number)
  await link.open(DEVICE)
  await new WakeFile(folder).set(new Date(Date.now() + 60_000))
  const early = startHelper()
  await available()
  await link.end()
  await early
  expect(await started()).toEqual([])

  await new WakeFile(folder).set(new Date(Date.now() - 1000))
  const helper = startHelper()
  await expect.poll(started, { timeout: 10_000 }).toHaveLength(1)
  await available()
  await link.end()
  await helper
  const [pid = 0] = await started()
  expect(process.kill(pid, 0)).toBe(true)
  process.kill(pid)
})
