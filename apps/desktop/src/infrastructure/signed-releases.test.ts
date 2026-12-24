import { createHash, generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { HELPER_PROTOCOL, HELPER_SWITCH, type ReleaseTrust } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import type { Layout } from "@workbench/packaging/layout"
import { signRelease } from "@workbench/packaging/release"
import * as programs from "@workbench/programs"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { BundleStore } from "./bundle-store.ts"
import { SignedReleases } from "./signed-releases.ts"

vi.mock("@workbench/programs", { spy: true })
const actual = await vi.importActual<typeof programs>("@workbench/programs")

const signal = new AbortController().signal
const trusted = generateKeyPairSync("ed25519")
const other = generateKeyPairSync("ed25519")
const os = process.platform as "win32" | "linux"
const arch = process.arch as "x64"
const MANIFEST = `https://release.test/workbench-test-${os}-${arch}.json`
const ARCHIVE = "https://release.test/update.zip"
const UNPACKED = 5000

let folder: string
let answers: Map<string, Buffer | Error>
let releases: SignedReleases
let store: BundleStore
let layout: Layout

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-releases-"))
  answers = new Map()
  layout = {
    archive: "zip",
    versions: () => join(folder, "versions"),
    program: version => join(version, "program"),
    unpack: () => ({ file: process.execPath, args: ["--eval", ""] }),
  }
  store = new BundleStore(join(folder, "installed"), layout)
  releases = releasesTrusting({ kind: "thumbprint", name: "A".repeat(40) })
})
afterEach(() => rm(folder, { recursive: true, force: true }))

function releasesTrusting(signer: ReleaseTrust["signer"]): SignedReleases {
  const trust: ReleaseTrust = {
    downloads: "https://release.test",
    key: trusted.publicKey.export({ type: "spki", format: "pem" }).toString(),
    ...(signer && { signer }),
  }
  return new SignedReleases({
    channel: currentChannel, trust, store, layout, cwd: folder,
    fetch: url => {
      const answer = answers.get(url)
      if (answer instanceof Error) return Promise.reject(answer)
      return Promise.resolve(answer ? new Response(new Uint8Array(answer), { headers: { "content-length": String(answer.length) } }) : new Response(null, { status: 404 }))
    },
  })
}

async function publish(changes: { key?: typeof trusted, arch?: "x64" | "arm64" } = {}): Promise<void> {
  const file = join(folder, "update.zip")
  await writeFile(file, "update bytes")
  const release = await signRelease({ file, version: "0.2.0", os, arch: changes.arch ?? arch, url: ARCHIVE, unpacked: UNPACKED }, (changes.key ?? trusted).privateKey)
  answers.set(MANIFEST, Buffer.from(JSON.stringify(release)))
  answers.set(ARCHIVE, Buffer.from("update bytes"))
}

test("reads the newest release the channel signed for this computer", async () => {
  await publish()
  const digest = createHash("sha256").update("update bytes").digest("hex")
  expect(await releases.latest(signal)).toMatchObject({ version: "0.2.0", os, arch, digest })
})

test("refuses a release of another key, for another computer or without a structure", async () => {
  await publish({ key: other })
  await expect(releases.latest(signal)).rejects.toMatchObject({ problem: "unverified" })
  await publish({ arch: arch === "x64" ? "arm64" : "x64" })
  await expect(releases.latest(signal)).rejects.toMatchObject({ problem: "unverified" })
  answers.set(MANIFEST, Buffer.from("<html>"))
  await expect(releases.latest(signal)).rejects.toMatchObject({ problem: "unverified" })
})

test("a lost connection and a missing list are interruptions", async () => {
  await expect(releases.latest(signal)).rejects.toMatchObject({ problem: "interrupted" })
  answers.set(MANIFEST, new Error("net::ERR_CONNECTION_RESET"))
  await expect(releases.latest(signal)).rejects.toMatchObject({ problem: "interrupted" })
})

describe("a trust that names no signer", () => {
  let unsigned: SignedReleases
  let asked: string[]

  beforeEach(() => {
    unsigned = releasesTrusting(undefined)
    asked = []
    // The unpacked archive holds no program, so only the new program's answer to its identity question is made up.
    vi.mocked(programs.run).mockImplementation(async (command, signal, input) => {
      if (!command.args.includes(HELPER_SWITCH)) return actual.run(command, signal, input)
      asked.push(command.file)
      return { code: 0, stdout: `${JSON.stringify({ protocol: HELPER_PROTOCOL, version: "0.2.0" })}\n`, stderr: "" }
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(programs.run).mockReset()
  })

  test.each(["win32", "linux"] as const)("prepares an unsigned program on %s, which only the signed release vouches for", async system => {
    await publish()
    const release = await unsigned.latest(signal)
    vi.spyOn(process, "platform", "get").mockReturnValue(system)
    await unsigned.prepare(release, () => undefined, signal)
    expect(asked).toEqual([store.program("0.2.0")])
  })

  test("refuses an unsigned program on macOS before starting it", async () => {
    await publish()
    const release = await unsigned.latest(signal)
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin")
    await expect(unsigned.prepare(release, () => undefined, signal)).rejects.toThrow("This package doesn't say who signs Workbench")
    expect(asked).toEqual([])
  })
})
