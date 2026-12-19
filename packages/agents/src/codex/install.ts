import { join } from "node:path"

import { z } from "zod"

import { findExecutable, requireVariable } from "../executable.ts"
import { SetupFailure, unsupported, unverified } from "../failure.ts"
import { osName, type AgentHost, type Environment, type Platform } from "../host.ts"
import { verifyAuthenticode } from "../platform-signature.ts"
import { run } from "../process.ts"
import { downloadVerified, fetchMetadata, requireWritable, withDownloadFolder } from "../publisher.ts"
import type { PreparedInstall } from "../reviewed-install.ts"
import { installFolder, profileFolder } from "./probe.ts"

const RELEASES = "https://releases.openai.com/codex"
const GITHUB_RELEASES = "https://api.github.com/repos/openai/codex/releases/tags"
const PUBLISHER = "OpenAI OpCo, LLC"
const TAG_PREFIX = "rust-v"

const TRIPLE: Readonly<Record<Platform["os"], Readonly<Record<Platform["arch"], string>>>> = {
  win32: { x64: "x86_64-pc-windows-msvc", arm64: "aarch64-pc-windows-msvc" },
  darwin: { x64: "x86_64-apple-darwin", arm64: "aarch64-apple-darwin" },
  linux: { x64: "x86_64-unknown-linux-musl", arm64: "aarch64-unknown-linux-musl" },
}

/** The release list names no sizes. */
const DOWNLOAD_MB: Readonly<Record<Platform["os"], number>> = { win32: 210, darwin: 190, linux: 200 }

const releaseSchema = z.object({
  tag_name: z.string().regex(/^rust-v\d+\.\d+\.\d+$/),
  assets: z.array(z.object({ name: z.string(), digest: z.string().nullish() })),
})
type Release = z.infer<typeof releaseSchema>

export async function prepareCodex(host: AgentHost, platform: Platform, signal: AbortSignal, pinned?: string): Promise<PreparedInstall> {
  const list = pinned === undefined ? `${RELEASES}/channels/latest` : `${RELEASES}/releases/${pinned}/release.json`
  const published = await readRelease(host, list, signal)
  const version = published.tag_name.slice(TAG_PREFIX.length)
  if (pinned !== undefined && version !== pinned) throw unverified("The publisher's release list doesn't match this version.")
  const mirrored = await readRelease(host, `${GITHUB_RELEASES}/${published.tag_name}`, signal)

  const script = platform.os === "win32" ? "install.ps1" : "install.sh"
  const packageDigest = agreedDigest(published, mirrored, `codex-package-${TRIPLE[platform.os][platform.arch]}.tar.gz`)
  const scriptDigest = agreedDigest(published, mirrored, script)

  const env = await host.environment(signal)
  const folder = installFolder(env)
  const packages = join(profileFolder(env), "packages", "standalone")
  const source = `${RELEASES}/releases/${version}/${script}`

  return {
    plan: {
      publisher: PUBLISHER,
      source,
      version,
      os: osName(platform),
      arch: platform.arch,
      prerequisites: [...codexPrerequisites(platform), `${DOWNLOAD_MB[platform.os]} MB download`],
      changes: [
        `Adds codex to ${folder}`,
        `Keeps the program in ${packages}`,
        platform.os === "win32" ? "Adds that folder to your user PATH" : "Adds that folder to PATH in your shell profile",
      ],
      digest: packageDigest,
    },
    evidence: [packageDigest, scriptDigest],
    execute: async running => {
      await requireTools(platform, env)
      await requireWritable(folder)
      await requireWritable(packages)
      await withDownloadFolder(host, async downloads => {
        const file = join(downloads, script)
        await downloadVerified(host, { url: source, file, digest: scriptDigest }, running)
        const installer = await installerFor(platform, file, env, host.neutralFolder, running)
        // The script checks the package against the digests compared above before it installs anything.
        const { code } = await run({
          file: installer.file,
          args: [...installer.args, version],
          env: { ...env, CODEX_NON_INTERACTIVE: "1" },
          cwd: host.neutralFolder,
        }, running)
        if (code !== 0) throw new SetupFailure("uncertain", `OpenAI's installer stopped with code ${code}.`, "retry")
      })
    },
  }
}

async function installerFor({ os }: Platform, script: string, env: Environment, cwd: string, signal: AbortSignal) {
  if (os !== "win32") return { file: "/bin/sh", args: [script, "--release"] }
  await verifyAuthenticode({ file: script, env, cwd }, PUBLISHER, signal)
  return {
    file: join(requireVariable(env, "SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Release"],
  }
}

async function readRelease(host: AgentHost, url: string, signal: AbortSignal): Promise<Release> {
  const release = releaseSchema.safeParse(JSON.parse(Buffer.from(await fetchMetadata(host, url, signal)).toString("utf8")))
  if (!release.success) throw unverified("The publisher's release list couldn't be read.")
  return release.data
}

/** OpenAI's release host and GitHub must name the same bytes. */
function agreedDigest(published: Release, mirrored: Release, name: string): string {
  const [first, second] = [published, mirrored].map(release => release.assets.find(asset => asset.name === name)?.digest)
  if (!first) throw unsupported(`Unsupported platform. This Codex release has no ${name}.`)
  const digest = /^sha256:([0-9a-f]{64})$/.exec(first)?.[1]
  if (first !== second || digest === undefined) throw unverified("OpenAI's release host and GitHub list different checksums.")
  return digest
}

export function codexPrerequisites({ os }: Platform): string[] {
  switch (os) {
    case "win32": return ["Windows 11"]
    case "darwin": return ["macOS 12 or later", "curl and tar"]
    case "linux": return ["Ubuntu 20.04, Debian 10 or later", "curl or wget, and tar"]
  }
}

async function requireTools({ os }: Platform, env: Environment): Promise<void> {
  if (os === "win32") return
  const downloader = await findExecutable("curl", env, []) ?? await findExecutable("wget", env, [])
  const archiver = await findExecutable("tar", env, [])
  const missing = [...(downloader ? [] : ["curl or wget"]), ...(archiver ? [] : ["tar"])]
  if (missing.length > 0) throw new SetupFailure("unsupported", `Install ${missing.join(" and ")} first.`, "retry")
}
