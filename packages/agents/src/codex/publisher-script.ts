import { run, type Completed, type Environment } from "@workbench/programs"

import type { Platform } from "../host.ts"
import { powershell } from "../powershell.ts"

interface PublisherScript {
  readonly file: string
  readonly version: string
  /** The address under which the script looks for this version's files. */
  readonly release: string
  /** Holds the files that the script may have, under their published names. Nothing else is there for it. */
  readonly files: string
  readonly env: Environment
  readonly cwd: string
}

/** Nobody listens there, so a download that goes around the functions below fails instead of reaching a host. */
const NO_NETWORK = "http://127.0.0.1:9"

/** A function comes before a program of the same name, and the body in round brackets keeps its variables to itself. */
const SHELL = `
curl() (
  address='' output=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -o) output=$2; shift ;;
      https://*) address=$1 ;;
    esac
    shift
  done
  name=\${address#"$WORKBENCH_RELEASE/"}
  case "$name" in '' | */*) exit 22 ;; esac
  [ -f "$WORKBENCH_FILES/$name" ] || exit 22
  if [ -n "$output" ]; then cp "$WORKBENCH_FILES/$name" "$output"; else cat "$WORKBENCH_FILES/$name"; fi
)
wget() { return 1; }
set -- --release "$WORKBENCH_VERSION"
. "$WORKBENCH_SCRIPT"
`

const POWERSHELL = `
function Invoke-WebRequest {
  [CmdletBinding()]
  param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile, [int]$TimeoutSec)
  $release = "$env:WORKBENCH_RELEASE/"
  $name = if ($Uri.StartsWith($release, [StringComparison]::Ordinal)) { $Uri.Substring($release.Length) }
  $file = Join-Path $env:WORKBENCH_FILES ([string]$name)
  if ($name -notmatch '^[\\w.-]+$' -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Not part of the reviewed release: $Uri" }
  if ($OutFile) { Copy-Item -LiteralPath $file -Destination $OutFile -ErrorAction Stop } else { [pscustomobject]@{ Content = [IO.File]::ReadAllText($file) } }
}
function Invoke-RestMethod { throw 'Not part of the reviewed release' }
[Net.WebRequest]::DefaultWebProxy = New-Object Net.WebProxy '${NO_NETWORK}'
& $env:WORKBENCH_SCRIPT -Release $env:WORKBENCH_VERSION
`

/**
 * Runs OpenAI's own installer without a network. It starts the program it installed before it ends, so a check afterwards
 * would be too late. Every download it asks for is answered from the files that Workbench compared with the reviewed checksums.
 */
export function runPublisherScript({ os }: Platform, { file, version, release, files, env, cwd }: PublisherScript, signal: AbortSignal): Promise<Completed> {
  const bound = {
    ...env,
    CODEX_NON_INTERACTIVE: "1", CODEX_INSTALLER_USE_RELEASES_OPENAI_COM: "1",
    WORKBENCH_SCRIPT: file, WORKBENCH_VERSION: version, WORKBENCH_RELEASE: release, WORKBENCH_FILES: files,
  }
  if (os === "win32") return powershell(POWERSHELL, { env: bound, cwd }, signal)
  const closed = Object.fromEntries(["http_proxy", "https_proxy", "all_proxy", "HTTPS_PROXY", "ALL_PROXY"].map(name => [name, NO_NETWORK]))
  return run({ file: "/bin/sh", args: ["-c", SHELL, "sh"], env: { ...bound, ...closed, no_proxy: "", NO_PROXY: "" }, cwd }, signal)
}
