import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { SESSION_FILE_VARIABLE, SESSION_SWITCH } from "@workbench/contracts"
import { createNonce, prove, receive, send } from "@workbench/helper/conversation"
import { compileCSharp, LINK_TARGET } from "@workbench/packaging/csharp"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { SecretFile } from "./secret-file.ts"
import { ATTACH, SessionGate } from "./session-gate.ts"

const VARIABLE = "WORKBENCH_SESSION"

// The small program that an agent starts as its link on Windows, against the window's real gate.
describe.runIf(process.platform === "win32")("the link of Windows", () => {
  let built: string
  let program: string
  let folder: string
  let address: string
  let gate: SessionGate
  let admitted: Socket[]

  beforeAll(async () => {
    built = await mkdtemp(join(tmpdir(), "workbench-link-"))
    program = join(built, "session-link.exe")
    await compileCSharp(join(import.meta.dirname, "..", "..", "launcher", "link.cs"), program, LINK_TARGET)
  })
  afterAll(() => rm(built, { recursive: true, force: true }))

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "workbench-link-session-"))
    address = `\\\\.\\pipe\\workbench-test-${createNonce()}`
    admitted = []
    gate = new SessionGate(caller => {
      admitted.push(caller)
      // Plays the window's tool server: every line comes back with a mark.
      caller.on("data", data => caller.write(String(data).replaceAll(/^(.+)$/gm, "window heard $1")))
    })
    await gate.listen(address)
  })
  afterEach(async () => {
    await gate.close()
    await rm(folder, { recursive: true, force: true })
  })

  interface Run { readonly code: Promise<number | null>, readonly output: () => string, readonly errors: () => string, readonly input: NodeJS.WritableStream }

  /** Starts the link as an agent does: no secret in its arguments, the secret in a variable or a file. */
  function start(env: Record<string, string>, to = address): Run {
    const child = spawn(program, [SESSION_SWITCH, to, VARIABLE], { env: { SystemRoot: process.env["SystemRoot"] ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] })
    let output = ""
    let errors = ""
    child.stdout.on("data", data => { output += String(data) })
    child.stderr.on("data", data => { errors += String(data) })
    child.stdin.on("error", () => undefined)
    const code = once(child, "exit").then(([exit]) => exit as number | null)
    return { code, output: () => output, errors: () => errors, input: child.stdin }
  }

  // Codex's settings turn every backslash of an argument into a slash.
  test.each([["backslashes", false], ["slashes", true]])("with the secret in its variable and the address in %s it passes bytes both ways, and ends with its input", async (_how, turned) => {
    const link = start({ [VARIABLE]: gate.secret }, turned ? address.replaceAll("\\", "/") : address)
    link.input.write("{\"jsonrpc\":\"2.0\",\"id\":1}\n")
    await expect.poll(link.output).toBe("window heard {\"jsonrpc\":\"2.0\",\"id\":1}\n")
    expect(admitted).toHaveLength(1)
    link.input.end()
    expect(await link.code).toBe(0)
  })

  test("it ends when the session ends", async () => {
    const link = start({ [VARIABLE]: gate.secret })
    await expect.poll(() => admitted.length).toBe(1)
    await gate.close()
    expect(await link.code).toBe(0)
  })

  test.each([["no secret", undefined], ["an empty one", ""], ["a guess", "0".repeat(64)], ["one that isn't hexadecimal", "z".repeat(64)]])("%s opens nothing", async (_what, secret) => {
    const link = start(secret === undefined ? {} : { [VARIABLE]: secret })
    link.input.write("{\"jsonrpc\":\"2.0\",\"id\":1}\n")
    expect(await link.code).toBe(1)
    expect(link.output()).toBe("")
    expect(admitted).toEqual([])
  })

  test("a window that doesn't know the secret hears nothing of the agent", async () => {
    const heard: string[] = []
    const impostor = createServer(caller => {
      const next = receive(caller)
      void (async () => {
        const { nonce } = await next() as { nonce: string }
        const desktop = createNonce()
        await send(caller, { nonce: desktop, proof: prove("1".repeat(64), "desktop", { desktop, other: nonce }, ATTACH) })
        caller.on("data", data => heard.push(String(data)))
      })().catch(() => undefined)
    })
    const fake = `\\\\.\\pipe\\workbench-test-${createNonce()}`
    await new Promise<void>(resolve => impostor.listen(fake, resolve))
    try {
      const link = start({ [VARIABLE]: gate.secret }, fake)
      link.input.write("{\"jsonrpc\":\"2.0\",\"id\":1}\n")
      expect(await link.code).toBe(1)
      expect(heard).toEqual([])
      expect(link.output()).toBe("")
    } finally {
      await new Promise(resolve => impostor.close(resolve))
    }
  })

  test("a window that never answers is given up after the time either side waits", async () => {
    const silent = createServer(caller => caller.resume())
    const quiet = `\\\\.\\pipe\\workbench-test-${createNonce()}`
    await new Promise<void>(resolve => silent.listen(quiet, resolve))
    try {
      const began = Date.now()
      expect(await start({ [VARIABLE]: gate.secret }, quiet).code).toBe(1)
      expect(Date.now() - began).toBeLessThan(9000)
    } finally {
      await new Promise(resolve => silent.close(resolve))
    }
  })

  test("from the file it reads the secret, the file is away while it is connected, and back for the agent's restart", async () => {
    const gated: SessionGate = new SessionGate(caller => {
      file.follow(caller)
      caller.on("data", data => caller.write(String(data)))
    })
    const file = new SecretFile(join(folder, "workbench.secret"), gated.secret, error => { throw error })
    const own = `\\\\.\\pipe\\workbench-test-${createNonce()}`
    await gated.listen(own)
    try {
      const path = await file.offer()
      const first = start({ [SESSION_FILE_VARIABLE]: path }, own)
      first.input.write("one\n")
      await expect.poll(first.output).toBe("one\n")
      expect(existsSync(path)).toBe(false)
      // The agent starts itself again: the new link waits while the old one still holds the session.
      const second = start({ [SESSION_FILE_VARIABLE]: path }, own)
      await new Promise(resolve => setTimeout(resolve, 300))
      first.input.end()
      expect(await first.code).toBe(0)
      second.input.write("two\n")
      await expect.poll(second.output).toBe("two\n")
      second.input.end()
      expect(await second.code).toBe(0)
    } finally {
      await gated.close()
      await file.close()
    }
  })

  test("without its folder the session is over, and it stops waiting for the file at once", async () => {
    const gone = join(folder, "ended")
    await mkdir(gone)
    await rm(gone, { recursive: true })
    const began = Date.now()
    const link = start({ [SESSION_FILE_VARIABLE]: join(gone, "workbench.secret") })
    expect(await link.code).toBe(1)
    expect(Date.now() - began).toBeLessThan(5000)
    expect(link.errors()).toContain("The Workbench session of this agent has ended")
  })
})
