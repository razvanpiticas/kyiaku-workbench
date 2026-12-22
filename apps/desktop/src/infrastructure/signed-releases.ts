import { createPublicKey } from "node:crypto"
import { rm } from "node:fs/promises"
import { join } from "node:path"

import { downloadVerified, fetchMetadata, run, verifyAppleTeam, verifyAuthenticode, type AgentHost } from "@workbench/agents"
import { HELPER_COMMAND, HELPER_SWITCH, UPDATE_PROBLEM, type Release, type ReleaseTrust } from "@workbench/contracts"
import type { Channel } from "@workbench/packaging/channel"
import type { Layout } from "@workbench/packaging/layout"
import { latestManifest, readRelease } from "@workbench/packaging/release"

import { UpdateFailure, type ReleaseSource } from "../application/updates.ts"
import type { BundleStore } from "./bundle-store.ts"
import { expecting } from "./expected-problems.ts"
import { readIdentity } from "./helper-tool.ts"

interface ReleaseDependencies {
  readonly channel: Channel
  readonly trust: ReleaseTrust
  readonly store: BundleStore
  readonly layout: Layout
  readonly fetch: AgentHost["fetch"]
  /** Empty folder the new program is asked from. */
  readonly cwd: string
}

/** Stays free beside an update, so that everything else on this computer can go on saving its files. */
const SPARE_BYTES = 256 * 1024 * 1024

/** Reads the channel's releases and prepares one. Nothing from a release runs before all of it was verified. */
export class SignedReleases implements ReleaseSource {
  readonly #deps: ReleaseDependencies

  constructor(deps: ReleaseDependencies) {
    this.#deps = deps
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
    const { store, layout } = this.#deps
    const { version, url, digest, size, unpacked } = release
    await expecting(async () => {
      const folder = await store.prepare(version)
      // The archive goes only after it was unpacked.
      if (await store.free() < size + unpacked + SPARE_BYTES) throw new UpdateFailure(UPDATE_PROBLEM.space, "The update doesn't fit on the disk")
      const name = `download.${layout.archive}`
      const archive = join(folder, name)
      await downloadVerified(this.#deps, { url, digest, size, file: archive, onProgress }, signal)
      const { code } = await this.#run({ ...layout.unpack(name), cwd: folder }, signal)
      if (code !== 0) {
        // The command names its reason only in the member's language. Less than the spare room means others took the space.
        const problem = await store.free() < SPARE_BYTES ? UPDATE_PROBLEM.space : UPDATE_PROBLEM.refused
        throw new UpdateFailure(problem, `Unpacking ended with ${code}`)
      }
      await rm(archive)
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
    const { stdout } = await this.#run({ file, args: [HELPER_SWITCH, HELPER_COMMAND.identity], cwd }, signal)
    if (readIdentity(stdout)?.version !== version) throw new UpdateFailure(UPDATE_PROBLEM.start, "The new helper doesn't name its version")
  }

  #run(command: { readonly file: string, readonly args: readonly string[], readonly cwd: string }, signal: AbortSignal) {
    return run({ ...command, env: process.env }, signal)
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
