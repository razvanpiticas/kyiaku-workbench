import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { awaitSecret, SecretFile } from "./secret-file.ts"

let folder: string
let file: string
let secret: SecretFile
const failed = vi.fn()

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-secret-"))
  file = join(folder, "secret")
  secret = new SecretFile(file, "known", failed)
})
afterEach(async () => {
  expect(failed).not.toHaveBeenCalled()
  await rm(folder, { recursive: true, force: true })
})

const connect = () => {
  const caller = new Socket()
  secret.follow(caller)
  return caller
}
const there = () => expect.poll(() => existsSync(file))

test("the file is there only while nobody is connected", async () => {
  expect(await secret.offer()).toBe(file)
  expect(await readFile(file, "utf8")).toBe("known")
  const [first, second] = [connect(), connect()]
  await there().toBe(false)
  first.destroy()
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(existsSync(file)).toBe(false)
  second.destroy()
  await there().toBe(true)
  connect()
  await there().toBe(false)
})

test("a link that is faster than the window waits for the file", async () => {
  await secret.offer()
  const before = connect()
  await there().toBe(false)
  const waiting = awaitSecret(file)
  before.destroy()
  expect(await waiting).toBe("known")
})

test("an agent that is told the secret in another way leaves no file, and an ended session none either", async () => {
  connect().destroy()
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(existsSync(file)).toBe(false)
  await secret.offer()
  const last = connect()
  await secret.close()
  last.destroy()
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(existsSync(file)).toBe(false)
  await rm(folder, { recursive: true })
  await expect(awaitSecret(file)).rejects.toThrow("ENOENT")
})
