import { execFile, execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { afterAll, beforeAll, expect, test, vi } from "vitest"

import { detachSign, findGpg, signRpms } from "./sign.ts"

const run = promisify(execFile)
const KEY = "Workbench Test Releases"

let folder: string
let gpg: { readonly key: string, readonly passphraseFile: string }
// Git's gpg on Windows names its agent's socket after the home, which must be written as /c/Users/..., without a colon.
const home = () => join(folder, "gnupg").replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
const env = () => ({ ...process.env, GNUPGHOME: home() })
const gpgRun = (...args: string[]) => run(findGpg(), ["--batch", ...args], { env: env() })

/** A throwaway key with a passphrase in its own home, so no key of the computer is used or changed. */
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-gpg-"))
  await mkdir(join(folder, "gnupg"), { mode: 0o700 })
  vi.stubEnv("GNUPGHOME", home())
  const passphraseFile = join(folder, "passphrase")
  await writeFile(passphraseFile, "a throwaway passphrase\n", { mode: 0o600 })
  await gpgRun("--pinentry-mode", "loopback", "--passphrase-file", passphraseFile, "--quick-gen-key", KEY, "ed25519", "sign", "never")
  gpg = { key: KEY, passphraseFile }
})

afterAll(async () => {
  const gpgconf = join(dirname(findGpg()), process.platform === "win32" ? "gpgconf.exe" : "gpgconf")
  await run(gpgconf, ["--kill", "gpg-agent"], { env: env() })
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

test("a detached signature verifies the file, and a changed byte fails it", async () => {
  const file = join(folder, "workbench-linux-x64.deb")
  await writeFile(file, "the package's bytes")
  await detachSign([file], gpg)
  expect(await readFile(`${file}.asc`, "utf8")).toMatch(/^-----BEGIN PGP SIGNATURE-----/)
  const { stderr } = await gpgRun("--verify", `${file}.asc`, file)
  expect(stderr).toContain(`Good signature from "${KEY}"`)

  await writeFile(file, "the package's bytes!")
  await expect(gpgRun("--verify", `${file}.asc`, file)).rejects.toThrow(`BAD signature from "${KEY}"`)
})

const hasRpmsign = (() => {
  try {
    execFileSync("rpmsign", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

test.skipIf(!hasRpmsign)("an rpm is signed inside the package, and rpm checks it against the imported key", async () => {
  const rpm = join(folder, "workbench-linux-x64.rpm")
  const spec = join(folder, "workbench.spec")
  await writeFile(spec, "Name: workbench-sign-test\nVersion: 1\nRelease: 1\nSummary: s\nLicense: Apache-2.0\nBuildArch: noarch\n%description\nd\n%files\n")
  await run("rpmbuild", ["-bb", "--define", `_rpmdir ${folder}`, "--define", "_build_name_fmt workbench.rpm", spec])
  await rm(rpm, { force: true })
  await run("mv", [join(folder, "workbench.rpm"), rpm])
  await signRpms([rpm], gpg)
  const key = join(folder, "key.asc")
  await writeFile(key, (await gpgRun("--armor", "--export", KEY)).stdout)
  const rpmEnv = { ...env(), HOME: folder }
  await run("rpmkeys", ["--dbpath", join(folder, "rpmdb"), "--import", key], { env: rpmEnv })
  const { stdout } = await run("rpmkeys", ["--dbpath", join(folder, "rpmdb"), "--checksig", rpm], { env: rpmEnv })
  expect(stdout).toContain("signatures OK")
})
