import { release } from "node:os"
import { join } from "node:path"

import { downloadVerified, fetchMetadata, fileDigest, run, SetupFailure, unverified } from "@workbench/programs"
import { createMessage, readKey, readSignature, verify } from "openpgp"
import { z } from "zod"

import { homeFolder } from "../executable.ts"
import { unsupported } from "../failure.ts"
import { osName, type AgentHost, type Platform } from "../host.ts"
import { verifyAppleTeam, verifyAuthenticode } from "../platform-signature.ts"
import { requireWritable, withDownloadFolder } from "../publisher.ts"
import type { PreparedInstall } from "../reviewed-install.ts"
import { findClaude, installFolder } from "./probe.ts"
import { RELEASE_KEY, RELEASE_KEY_FINGERPRINT } from "./release-key.ts"

const RELEASES = "https://downloads.claude.ai/claude-code-releases"
const PUBLISHER = "Anthropic, PBC"
const APPLE_TEAM = "Q6L2SF6YDW"
const WINDOWS_1809 = 17763
const MACOS_13 = 22

const versionSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
const manifestSchema = z.object({
  version: versionSchema,
  platforms: z.record(z.string(), z.object({
    binary: z.enum(["claude", "claude.exe"]),
    checksum: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.int().positive(),
  })),
})

export async function prepareClaude(host: AgentHost, platform: Platform, signal: AbortSignal, pinned?: string): Promise<PreparedInstall> {
  requireSupportedSystem(platform)
  const version = pinned ?? readVersion(await fetchMetadata(host, `${RELEASES}/latest`, signal))
  const target = `${platform.os}-${platform.arch}`
  const manifest = await readManifest(host, version, signal)
  const build = manifest.platforms[target]
  if (!build) throw unsupported(`Unsupported platform. Claude Code ${version} has no build for ${target}.`)

  const env = await host.environment(signal)
  const folder = installFolder(env)
  const versions = join(homeFolder(env), ".local", "share", "claude")
  const source = `${RELEASES}/${version}/${target}/${build.binary}`

  return {
    plan: {
      publisher: PUBLISHER,
      source,
      version,
      os: osName(platform),
      arch: platform.arch,
      prerequisites: [...claudePrerequisites(platform), `${Math.ceil(build.size / 1_000_000)} MB download`],
      changes: [
        `Adds ${join(folder, build.binary)}`,
        `Keeps program versions in ${versions}`,
        "Claude Code then updates itself in the background",
      ],
      digest: build.checksum,
    },
    evidence: [build.checksum],
    execute: async (running, onProgress) => {
      await requireWritable(folder)
      await requireWritable(versions)
      await withDownloadFolder(host, async downloads => {
        const file = join(downloads, build.binary)
        await downloadVerified(host, { url: source, file, digest: build.checksum, size: build.size, onProgress }, running)
        const signed = { file, env, cwd: host.neutralFolder }
        if (platform.os === "win32") await verifyAuthenticode(signed, PUBLISHER, running)
        if (platform.os === "darwin") await verifyAppleTeam(signed, APPLE_TEAM, running)
        const { code } = await run({ file, args: ["install", version], env, cwd: host.neutralFolder }, running)
        if (code !== 0) throw new SetupFailure("uncertain", `Anthropic's installer stopped with code ${code}.`, "retry")
      })
      const installed = await findClaude(env)
      if (!installed || await fileDigest(installed) !== build.checksum) {
        throw unverified("The installed program isn't the one you reviewed.")
      }
    },
  }
}

async function readManifest(host: AgentHost, version: string, signal: AbortSignal) {
  const url = `${RELEASES}/${version}/manifest.json`
  const [manifest, signature] = await Promise.all([
    fetchMetadata(host, url, signal),
    fetchMetadata(host, `${url}.sig`, signal),
  ])
  await verifyManifest(manifest, signature)
  const parsed = manifestSchema.safeParse(JSON.parse(Buffer.from(manifest).toString("utf8")))
  if (!parsed.success || parsed.data.version !== version) throw unverified("The publisher's release list doesn't match this version.")
  return parsed.data
}

async function verifyManifest(manifest: Uint8Array, signature: Uint8Array): Promise<void> {
  const key = await readKey({ armoredKey: RELEASE_KEY })
  if (key.getFingerprint() !== RELEASE_KEY_FINGERPRINT) throw new Error("The pinned Claude Code release key was altered")
  try {
    const { signatures } = await verify({
      message: await createMessage({ binary: manifest }),
      signature: await readSignature({ armoredSignature: Buffer.from(signature).toString("utf8") }),
      verificationKeys: key,
      expectSigned: true,
      format: "binary",
    })
    await Promise.all(signatures.map(({ verified }) => verified))
  } catch {
    throw unverified("The release list isn't signed by Anthropic.")
  }
}

function readVersion(bytes: Uint8Array): string {
  const version = versionSchema.safeParse(Buffer.from(bytes).toString("utf8").trim())
  if (!version.success) throw unverified("The publisher's version couldn't be read.")
  return version.data
}

function requireSupportedSystem({ os }: Platform): void {
  const [major = 0, , build = 0] = release().split(".").map(Number)
  if (os === "win32" && build < WINDOWS_1809) throw unsupported("Unsupported platform. Claude Code needs Windows 10 1809 or later.")
  if (os === "darwin" && major < MACOS_13) throw unsupported("Unsupported platform. Claude Code needs macOS 13 or later.")
}

export function claudePrerequisites(platform: Platform): string[] {
  return [minimumSystem(platform), "4 GB of memory"]
}

function minimumSystem({ os }: Platform): string {
  switch (os) {
    case "win32": return "Windows 10 1809 or later"
    case "darwin": return "macOS 13 or later"
    case "linux": return "Ubuntu 20.04, Debian 10 or later"
  }
}
