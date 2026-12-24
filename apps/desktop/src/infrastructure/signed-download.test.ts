import { createHash, generateKeyPairSync } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, statfs, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { BuiltVideoTools } from "@workbench/contracts"
import { readRelease, signRelease } from "@workbench/packaging/release"
import { readVideoTools, signVideoTools } from "@workbench/packaging/video-tools"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import * as folders from "./folders.ts"
import { SignedDownload } from "./signed-download.ts"

vi.mock("./folders.ts", { spy: true })

const BYTES = Buffer.from("archive bytes")
const FILE = {
  version: "1.0.0", os: "linux", arch: "x64", url: "https://release.test/tools.zip",
  digest: createHash("sha256").update(BYTES).digest("hex"), size: BYTES.length, unpacked: 5000, signature: "",
} as const
/** The archive, what is inside it and the room that stays free. */
const NEEDED = BYTES.length + FILE.unpacked + 256 * 1024 * 1024
const signal = new AbortController().signal

let around: string
let folder: string
let answer: (signal: AbortSignal) => Response
let unpacks: string
let asked: number
let download: SignedDownload

beforeEach(async () => {
  around = await mkdtemp(join(tmpdir(), "workbench-download-"))
  folder = join(around, "1.0.0.part")
  await mkdir(folder)
  answer = () => new Response(BYTES)
  unpacks = "fs.writeFileSync('seen', fs.readFileSync('download.zip'))"
  asked = 0
  download = new SignedDownload({
    layout: { archive: "zip", unpack: () => ({ file: process.execPath, args: ["--eval", unpacks] }) },
    fetch: (_url, { signal }) => {
      asked += 1
      return Promise.resolve(answer(signal))
    },
  })
})
afterEach(async () => {
  vi.mocked(folders.freeBytes).mockReset()
  await rm(around, { recursive: true, force: true })
})

const fetchIt = (stop = signal, onBytes: (bytes: number) => void = () => undefined) => download.fetch(FILE, folder, onBytes, stop)

test("a whole file is unpacked inside its folder, and only its content stays", async () => {
  const heard: number[] = []
  await fetchIt(signal, bytes => heard.push(bytes))
  expect(heard.at(-1)).toBe(BYTES.length)
  expect(await readdir(folder)).toEqual(["seen"])
  expect(await readFile(join(folder, "seen"))).toEqual(BYTES)
})

test("a file that doesn't fit with room to spare isn't asked for, and what is missing is named", async () => {
  vi.mocked(folders.freeBytes).mockResolvedValue(NEEDED - 1)
  await expect(fetchIt()).rejects.toMatchObject({ problem: "space", missingBytes: 1 })
  expect(asked).toBe(0)
  expect(existsSync(folder)).toBe(false)
})

test("the free room is what the system says about the folder's disk", async () => {
  const { bavail, frsize } = await statfs(around)
  expect(Math.abs(await folders.freeBytes(around) - bavail * frsize)).toBeLessThan(1024 * 1024 * 1024)
})

test.each([
  ["a connection that ends in the middle", "interrupted", () => new Response(new ReadableStream({
    start: controller => controller.enqueue(BYTES.subarray(0, 5)),
    pull: controller => controller.error(new Error("net::ERR_CONNECTION_RESET")),
  }))],
  ["an answer that is no file", "interrupted", () => new Response(null, { status: 404 })],
  ["one changed byte", "unverified", () => new Response("archive byteZ")],
  ["more than the list says", "unverified", () => new Response(Buffer.alloc(1024 * 1024))],
])("%s leaves nothing behind, and nothing is unpacked", async (_name, problem, answers) => {
  answer = answers
  unpacks = `fs.writeFileSync(${JSON.stringify(join(around, "unpacked"))}, 'content')`
  await expect(fetchIt()).rejects.toMatchObject({ problem })
  expect(await readdir(around)).toEqual([])
})

test("stopping it leaves nothing behind", async () => {
  const stop = new AbortController()
  answer = signal => new Response(new ReadableStream({ start: controller => {
    controller.enqueue(BYTES.subarray(0, 5))
    signal.addEventListener("abort", () => controller.error(signal.reason))
  } }))
  await expect(fetchIt(stop.signal, () => stop.abort())).rejects.toMatchObject({ name: "AbortError" })
  expect(await readdir(around)).toEqual([])
})

test.each([
  ["others filled the disk", 0, "space"],
  ["it can't be read", NEEDED, "refused"],
])("an archive that isn't unpacked because %s leaves nothing behind", async (_name, free, problem) => {
  unpacks = "process.exit(1)"
  vi.mocked(folders.freeBytes).mockResolvedValueOnce(NEEDED).mockResolvedValue(free)
  await expect(fetchIt()).rejects.toMatchObject({ problem })
  expect(await readdir(around)).toEqual([])
})

test("only this channel's list of the video tools counts, and neither list passes as the other", async () => {
  const [channel, other] = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")]
  const { signature: _signature, ...file } = FILE
  const built: BuiltVideoTools = { kind: "video-tools", ...file }
  const list = signVideoTools(built, channel.privateKey)
  expect(readVideoTools(JSON.parse(JSON.stringify(list)), channel.publicKey)).toEqual(list)
  expect(() => readVideoTools(signVideoTools(built, other.privateKey), channel.publicKey)).toThrow("aren't signed by this channel")
  expect(() => readVideoTools({ ...list, size: list.size + 1 }, channel.publicKey)).toThrow("aren't signed by this channel")

  const installer = join(around, "installer.exe")
  await writeFile(installer, BYTES)
  const { protocol, ...release } = await signRelease({ ...FILE, file: installer }, channel.privateKey)
  expect(() => readVideoTools({ kind: "video-tools", ...release }, channel.publicKey)).toThrow("aren't signed by this channel")
  const { kind: _kind, ...tools } = list
  expect(() => readRelease({ ...tools, protocol }, channel.publicKey)).toThrow("isn't signed by this channel")
})
