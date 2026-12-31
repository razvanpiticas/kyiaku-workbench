import { createPublicKey } from "node:crypto"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { RELEASE_TRUST_FILE, releaseTrustSchema, VIDEO_TOOLS_FILE, type SignedFile, type SignedVideoTools } from "@workbench/contracts"
import { renameWhenFree } from "@workbench/helper/whole-file"
import { folderSize } from "@workbench/packaging/folder-size"
import { readVideoTools } from "@workbench/packaging/video-tools"

import type { InstalledTools, ToolsSource } from "../../application/editor/video-tools.ts"
import { isNewer } from "../../domain/versions.ts"
import { removeFolder } from "../folders.ts"
import type { SignedDownload } from "../signed-download.ts"

interface SignedVideoToolsDependencies<Offer extends SignedFile> {
  readonly offered: Offer
  /** Holds a folder for each version. */
  readonly folder: string
  readonly download: Pick<SignedDownload, "fetch">
  /** Ends every program of the video tools that still runs. */
  readonly release: () => Promise<void>
}

/** The end of a folder's name while it isn't whole. */
const PART = ".part"
/** A virus scanner reads new programs, and a model of several hundred megabytes, before it lets go of them. */
const SCAN_WAIT_MS = 10_000

/** Reads the list in the program's own folder. A copy without one, such as a build from the source, offers no video tools. */
export async function readOffered(program: string): Promise<SignedVideoTools | undefined> {
  const list = await readFile(join(program, VIDEO_TOOLS_FILE), "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  })
  if (list === undefined) return undefined
  const trust = releaseTrustSchema.parse(JSON.parse(await readFile(join(program, RELEASE_TRUST_FILE), "utf8")))
  const offered = readVideoTools(JSON.parse(list), createPublicKey(trust.key))
  if (offered.os !== process.platform || offered.arch !== process.arch) throw new Error("The video tools are for another kind of computer")
  return offered
}

/** One folder for each version. A version gets its name only once it is whole, so whatever has one can be used. */
export class SignedVideoToolsFolder<Offer extends SignedFile = SignedVideoTools> implements ToolsSource {
  readonly offered: Offer
  readonly #folder: string
  readonly #download: Pick<SignedDownload, "fetch">
  readonly #release: () => Promise<void>

  constructor({ offered, folder, download, release }: SignedVideoToolsDependencies<Offer>) {
    this.offered = offered
    this.#folder = folder
    this.#download = download
    this.#release = release
  }

  /** The folder of the version that is used, or nothing when none is whole. */
  async installedFolder(): Promise<string | undefined> {
    const version = newest(await this.#names())
    return version === undefined ? undefined : join(this.#folder, version)
  }

  async installed(): Promise<InstalledTools | undefined> {
    const version = newest(await this.#names())
    return version === undefined ? undefined : { version, bytes: await folderSize(join(this.#folder, version)) }
  }

  async tidy(): Promise<void> {
    const names = await this.#names()
    const version = newest(names)
    const old = names.filter(name => name !== version)
    if (old.length > 0) await this.#release()
    for (const name of old) await removeFolder(join(this.#folder, name))
  }

  async fetch(onBytes: (bytes: number) => void, signal: AbortSignal): Promise<void> {
    const { version } = this.offered
    const [part, whole] = [join(this.#folder, `${version}${PART}`), join(this.#folder, version)]
    await removeFolder(part)
    await mkdir(part, { recursive: true, mode: 0o700 })
    try {
      await this.#download.fetch(this.offered, part, onBytes, signal)
      await renameWhenFree(part, whole, SCAN_WAIT_MS)
    } catch (error) {
      await removeFolder(part)
      throw error
    }
  }

  async remove(): Promise<void> {
    await this.#release()
    for (const name of await this.#names()) {
      const removed = join(this.#folder, name.endsWith(PART) ? name : `${name}${PART}`)
      // Windows doesn't rename a folder in which a program runs, so nothing is ever half removed.
      if (!name.endsWith(PART)) await renameWhenFree(join(this.#folder, name), removed, 0)
      await removeFolder(removed)
    }
  }

  async #names(): Promise<string[]> {
    const entries = await readdir(this.#folder, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    return entries.filter(entry => entry.isDirectory()).map(({ name }) => name)
  }
}

function newest(names: readonly string[]): string | undefined {
  return names.filter(name => !name.endsWith(PART)).reduce<string | undefined>((best, name) => best === undefined || isNewer(name, best) ? name : best, undefined)
}
