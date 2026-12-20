import { unverified } from "./failure.ts"
import type { Environment } from "./host.ts"
import { powershell } from "./powershell.ts"
import { run } from "./process.ts"

interface SignedFile {
  readonly file: string
  readonly env: Environment
  readonly cwd: string
}

const AUTHENTICODE = "Get-AuthenticodeSignature -LiteralPath $env:WORKBENCH_SIGNED_FILE"
  + " | ForEach-Object { $_.Status.ToString(); $_.SignerCertificate.Subject; $_.SignerCertificate.Thumbprint }"

/**
 * Windows: the signature must be valid and name this organization. A thumbprint names one exact certificate that
 * Windows doesn't trust, such as a test certificate. The file must then be intact and signed with it.
 */
export async function verifyAuthenticode(signed: SignedFile, signer: string | { readonly thumbprint: string }, signal: AbortSignal): Promise<void> {
  const { code, stdout } = await powershell(AUTHENTICODE, { env: { ...signed.env, WORKBENCH_SIGNED_FILE: signed.file }, cwd: signed.cwd }, signal)
  const [status = "", subject = "", thumbprint] = stdout.split(/\r?\n/)
  if (typeof signer !== "string") {
    // A changed file reads as HashMismatch, and an unknown root as UnknownError.
    if (code !== 0 || !["Valid", "UnknownError"].includes(status) || thumbprint !== signer.thumbprint) {
      throw unverified("The file isn't signed with the expected certificate.")
    }
    return
  }
  const names = subject.includes(`O="${signer}"`) || subject.split(", ").includes(`O=${signer}`)
  if (code !== 0 || status !== "Valid" || !names) throw unverified(`The file isn't signed by ${signer}.`)
}

/** macOS: the code must be intact and signed by this Apple team. */
export async function verifyAppleTeam(signed: SignedFile, team: string, signal: AbortSignal): Promise<void> {
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`
  const { code } = await run({
    file: "/usr/bin/codesign",
    args: ["--verify", "--strict", "-R", requirement, signed.file],
    env: signed.env,
    cwd: signed.cwd,
  }, signal)
  if (code !== 0) throw unverified("The file isn't signed by the publisher.")
}
