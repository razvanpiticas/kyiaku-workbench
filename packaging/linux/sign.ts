import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"

import type { Signing } from "../signing.ts"

const run = promisify(execFile)

type Gpg = NonNullable<Signing["gpg"]>

/** Signs each rpm inside the package, so dnf and rpm -K check it against the imported key. It changes the rpm's bytes. */
export async function signRpms(files: readonly string[], { key, passphraseFile }: Gpg): Promise<void> {
  for (const file of files) {
    await run("rpmsign", [
      "--addsign",
      // Debian's and Ubuntu's rpm look for a gpg2 that they don't install.
      "--define", `__gpg ${findGpg()}`,
      "--define", `_gpg_name ${key}`,
      "--define", `_gpg_sign_cmd_extra_args --batch --pinentry-mode loopback --passphrase-file ${passphraseFile}`,
      file,
    ])
  }
}

/** Writes <file>.asc beside each file, an armoured detached signature that gpg --verify checks. */
export async function detachSign(files: readonly string[], { key, passphraseFile }: Gpg): Promise<void> {
  const gpg = findGpg()
  for (const file of files) {
    await run(gpg, [
      "--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-file", passphraseFile,
      "--local-user", key, "--armor", "--detach-sign", "--output", `${file}.asc`, file,
    ])
  }
}

/** Git's gpg on Windows, where it isn't on the path of every shell. Elsewhere the one on the path, by its full path, which rpm needs. */
export function findGpg(): string {
  const bundled = join(process.env["ProgramFiles"] ?? "", "Git", "usr", "bin", "gpg.exe")
  if (existsSync(bundled)) return bundled
  const found = (process.env["PATH"] ?? "").split(delimiter).map(folder => join(folder, "gpg")).find(file => existsSync(file))
  if (found === undefined) throw new Error("Signing Linux files needs gpg, which isn't installed")
  return found
}
