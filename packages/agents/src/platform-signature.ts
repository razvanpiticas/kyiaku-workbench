import { unverified } from "./failure.ts"
import type { Environment } from "./host.ts"
import { run } from "./process.ts"

interface SignedFile {
  readonly file: string
  readonly env: Environment
  readonly cwd: string
}

const AUTHENTICODE = "Get-AuthenticodeSignature -LiteralPath $env:WORKBENCH_SIGNED_FILE"
  + " | ForEach-Object { $_.Status.ToString(); $_.SignerCertificate.Subject }"

/** Windows: the signature must be valid and name this organization. */
export async function verifyAuthenticode(signed: SignedFile, organization: string, signal: AbortSignal): Promise<void> {
  // A PowerShell 7 module path would stop Windows PowerShell from loading the command.
  const env = Object.fromEntries(Object.entries(signed.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"))
  const { code, stdout } = await run({
    file: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", AUTHENTICODE],
    env: { ...env, WORKBENCH_SIGNED_FILE: signed.file },
    cwd: signed.cwd,
  }, signal)
  const [status, subject = ""] = stdout.split(/\r?\n/)
  const names = subject.includes(`O="${organization}"`) || subject.split(", ").includes(`O=${organization}`)
  if (code !== 0 || status !== "Valid" || !names) throw unverified(`The file isn't signed by ${organization}.`)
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
