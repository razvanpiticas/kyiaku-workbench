import { createHash } from "node:crypto"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { downloadVerified, fetchMetadata, SetupFailure, unverified, type Environment } from "@workbench/programs"
import { z } from "zod"

import { findExecutable } from "../executable.ts"
import { unsupported } from "../failure.ts"
import { osName, type AgentHost, type Platform } from "../host.ts"
import { verifyAuthenticode } from "../platform-signature.ts"
import { requireWritable, withDownloadFolder } from "../publisher.ts"
import type { PreparedInstall } from "../reviewed-install.ts"
import { installFolder, profileFolder } from "./probe.ts"
import { runPublisherScript } from "./publisher-script.ts"

const RELEASES = "https://releases.openai.com/codex"
const GITHUB_RELEASES = "https://api.github.com/repos/openai/codex/releases/tags"
const PUBLISHER = "OpenAI OpCo, LLC"
const TAG_PREFIX = "rust-v"
/** The list of checksums that the script compares the package with. */
const CHECKSUMS = "codex-package_SHA256SUMS"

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
  const target = TRIPLE[platform.os][platform.arch]
  const program = `codex-package-${target}.tar.gz`
  const packageDigest = agreedDigest(published, mirrored, program)
  const scriptDigest = agreedDigest(published, mirrored, script)

  const env = await host.environment(signal)
  const folder = installFolder(env)
  const packages = join(profileFolder(env), "packages", "standalone")
  const release = `${RELEASES}/releases/${version}`
  const source = `${release}/${script}`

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
    execute: async (running, onProgress) => {
      await requireTools(platform, env)
      await requireWritable(folder)
      await requireWritable(packages)
      await withDownloadFolder(host, async downloads => {
        const file = join(downloads, script)
        const files = join(downloads, "release")
        await mkdir(files)
        await downloadVerified(host, { url: source, file, digest: scriptDigest }, running)
        if (platform.os === "win32") await verifyAuthenticode({ file, env, cwd: host.neutralFolder }, PUBLISHER, running)
        await downloadVerified(host, { url: `${release}/${program}`, file: join(files, program), digest: packageDigest, onProgress }, running)
        await writeReleaseList(files, published.tag_name, program, packageDigest)
        // No command leads to what an earlier installation left here. The script would start it, and even keep it, unchecked.
        for (const left of ["current", join("releases", `${version}-${target}`)]) await rm(join(packages, left), { recursive: true, force: true })
        const { code } = await runPublisherScript(platform, { file, version, release, files, env, cwd: host.neutralFolder }, running)
        if (code !== 0) throw new SetupFailure("uncertain", `OpenAI's installer stopped with code ${code}.`, "retry")
      })
    },
  }
}

/** What the script reads about the release. It names the one reviewed package, so the script can install nothing else. */
async function writeReleaseList(folder: string, tag: string, program: string, digest: string): Promise<void> {
  const checksums = `${digest}  ${program}\n`
  const assets = [
    { name: program, digest: `sha256:${digest}` },
    { name: CHECKSUMS, digest: `sha256:${createHash("sha256").update(checksums).digest("hex")}` },
  ]
  await writeFile(join(folder, CHECKSUMS), checksums)
  await writeFile(join(folder, "release.json"), JSON.stringify({ tag_name: tag, assets }))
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
    case "darwin": return ["macOS 12 or later", "tar"]
    case "linux": return ["Ubuntu 20.04, Debian 10 or later", "tar"]
  }
}

async function requireTools({ os }: Platform, env: Environment): Promise<void> {
  if (os === "win32") return
  if (await findExecutable("tar", env, []) === undefined) throw new SetupFailure("unsupported", "Install tar first.", "retry")
}
