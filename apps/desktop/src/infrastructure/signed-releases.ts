import { createPublicKey } from "node:crypto"

import { verifyAppleTeam, verifyAuthenticode, type AgentHost } from "@workbench/agents"
import { HELPER_COMMAND, HELPER_SWITCH, UPDATE_PROBLEM, type Release, type ReleaseTrust } from "@workbench/contracts"
import type { Channel } from "@workbench/packaging/channel"
import type { Layout } from "@workbench/packaging/layout"
import { latestManifest, readRelease } from "@workbench/packaging/release"
import { fetchMetadata, run } from "@workbench/programs"

import { UpdateFailure, type ReleaseSource } from "../application/updates.ts"
import type { BundleStore } from "./bundle-store.ts"
import { expecting } from "./expected-problems.ts"
import { readIdentity } from "./helper-tool.ts"
import { SignedDownload } from "./signed-download.ts"

interface ReleaseDependencies {
  readonly channel: Channel
  readonly trust: ReleaseTrust
  readonly store: BundleStore
  readonly layout: Layout
  readonly fetch: AgentHost["fetch"]
  /** Empty folder the new program is asked from. */
  readonly cwd: string
}

/** Reads the channel's releases and prepares one. Nothing from a release runs before all of it was verified. */
export class SignedReleases implements ReleaseSource {
  readonly #deps: ReleaseDependencies
  readonly #download: SignedDownload

  constructor(deps: ReleaseDependencies) {
    this.#deps = deps
    this.#download = new SignedDownload(deps)
  }

  async latest(signal: AbortSignal): Promise<Release> {
    const { channel, trust } = this.#deps
    const { platform, arch } = process
    if ((platform !== "win32" && platform !== "darwin" && platform !== "linux") || (arch !== "x64" && arch !== "arm64")) {
      throw new Error(`Workbench has no releases for ${platform}-${arch}`)
    }
    const url = `${trust.downloads}/${latestManifest(channel, platform, arch)}`
    const bytes = await expecting(() => fetchMetadata(this.#deps, url, signal))
    const release = verified(() => readRelease(JSON.parse(Buffer.from(bytes).toString("utf8")), createPublicKey(trust.key)))
    if (release.os !== platform || release.arch !== arch) throw unverified("The release is for another kind of computer")
    return release
  }

  async prepare(release: Release, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<void> {
    const { version, size } = release
    await expecting(async () => {
      const folder = await this.#deps.store.prepare(version)
      await this.#download.fetch(release, folder, bytes => onProgress(bytes / size), signal)
      await this.#checkProgram(version, signal)
    })
  }

  /** The system's own signature first. Then the new program names its version and helper protocol itself. */
  async #checkProgram(version: string, signal: AbortSignal): Promise<void> {
    const { trust: { signer }, store, cwd } = this.#deps
    const file = store.program(version)
    const signed = { file, env: process.env, cwd }
    switch (signer?.kind) {
      case "organization": await verifyAuthenticode(signed, signer.name, signal); break
      case "thumbprint": await verifyAuthenticode(signed, { thumbprint: signer.name }, signal); break
      case "appleTeam": await verifyAppleTeam(signed, signer.name, signal); break
      // Windows and Linux programs may be unsigned: the signed release and its digest vouch for them. macOS starts no unsigned program.
      case undefined: if (process.platform === "darwin") throw new Error("This package doesn't say who signs Workbench")
    }
    const { stdout } = await run({ file, args: [HELPER_SWITCH, HELPER_COMMAND.identity], env: process.env, cwd }, signal)
    if (readIdentity(stdout)?.version !== version) throw new UpdateFailure(UPDATE_PROBLEM.start, "The new helper doesn't name its version")
  }
}

function verified<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    throw unverified("The release list isn't signed by this channel", error)
  }
}

function unverified(message: string, cause?: unknown): UpdateFailure {
  return new UpdateFailure(UPDATE_PROBLEM.unverified, message, { cause })
}
