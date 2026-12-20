import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { currentPlatform, type Platform } from "../host.ts"
import { runPublisherScript } from "./publisher-script.ts"

const RELEASE = "https://releases.openai.com/codex/releases/1.2.3"
const windows = process.platform === "win32"
let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench publisher's "))
  await mkdir(join(folder, "files"))
  await writeFile(join(folder, "files", "release.json"), "{\"tag_name\":\"rust-v1.2.3\"}")
  await writeFile(join(folder, "files", "codex-package-x.tar.gz"), Buffer.from([0, 255, 13, 10, 26]))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** Runs a script that asks for files the way OpenAI's own ones do. */
async function runScript(shell: string, powershell: string) {
  const file = join(folder, windows ? "install.ps1" : "install.sh")
  await writeFile(file, windows ? `param([string]$Release)\n$ErrorActionPreference = "Stop"\n${powershell}` : `set -eu\n${shell}`)
  const env = { ...process.env, OUT: join(folder, "out") }
  return runPublisherScript(currentPlatform() as Platform, { file, version: "1.2.3", release: RELEASE, files: join(folder, "files"), env, cwd: folder }, new AbortController().signal)
}

test("the script gets its version and the reviewed files in place of every download", async () => {
  const result = await runScript(`
command -v curl > /dev/null
list=$(curl -fsSL --connect-timeout 10 --max-time 30 "${RELEASE}/release.json")
curl -fsSL "${RELEASE}/codex-package-x.tar.gz" -o "$OUT"
printf '%s %s %s\\n' "$1" "$2" "$list"
`, `
Set-StrictMode -Version Latest
$list = Invoke-WebRequest -UseBasicParsing -Uri "${RELEASE}/release.json" -TimeoutSec 30
Invoke-WebRequest -UseBasicParsing -Uri "${RELEASE}/codex-package-x.tar.gz" -OutFile $env:OUT -TimeoutSec 300
Write-Host "--release $Release $($list.Content)"
`)
  expect(result).toMatchObject({ code: 0, stdout: "--release 1.2.3 {\"tag_name\":\"rust-v1.2.3\"}\n" })
  expect([...await readFile(join(folder, "out"))]).toEqual([0, 255, 13, 10, 26])
})

test.each([
  `${RELEASE}/another-file.tar.gz`,
  `${RELEASE}/../1.2.3/release.json`,
  "https://api.github.com/repos/openai/codex/releases/latest",
  "https://releases.openai.com/codex/channels/latest",
])("the script can't have %s", async address => {
  const result = await runScript(`curl -fsSL "${address}" -o "$OUT"`, `Invoke-WebRequest -UseBasicParsing -Uri "${address}" -OutFile $env:OUT`)
  expect(result.code).not.toBe(0)
  await expect(readFile(join(folder, "out"))).rejects.toThrow("ENOENT")
})

test.skipIf(!windows && !existsSync("/usr/bin/curl"))("a request that goes around that has no network", async () => {
  const address = "https://releases.openai.com/codex/channels/latest"
  const result = await runScript(
    `command curl -fsSL "${address}" || echo "ended with $?"`,
    `try { [Net.WebRequest]::Create("${address}").GetResponse() } catch { Write-Host $_.Exception.InnerException.Status }`,
  )
  // Nobody took the connection. An answer from the host, good or bad, would end otherwise.
  expect(result.stdout.trim()).toBe(windows ? "ConnectFailure" : "ended with 7")
})

test("a script that fails is told by its exit code", async () => {
  expect(await runScript("exit 3", "exit 3")).toMatchObject({ code: windows ? 1 : 3 })
})
