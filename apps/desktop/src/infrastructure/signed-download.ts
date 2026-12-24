import { rm } from "node:fs/promises"
import { dirname, join } from "node:path"

import { UPDATE_PROBLEM, type SignedFile } from "@workbench/contracts"
import type { Layout } from "@workbench/packaging/layout"
import { downloadVerified, run, type Fetcher } from "@workbench/programs"

import { UpdateFailure } from "../application/updates.ts"
import { expecting } from "./expected-problems.ts"
import { freeBytes, removeFolder } from "./folders.ts"

interface SignedDownloadDependencies extends Fetcher {
  readonly layout: Pick<Layout, "archive" | "unpack">
}

/** Stays free beside a download, so that everything else on this computer can go on saving its files. */
const SPARE_BYTES = 256 * 1024 * 1024

/** Fetches a file whose signature was checked already. Nothing in it is unpacked before its bytes were checked too. */
export class SignedDownload {
  readonly #deps: SignedDownloadDependencies

  constructor(deps: SignedDownloadDependencies) {
    this.#deps = deps
  }

  /**
   * Fills an empty folder with what is in the file. `onBytes` hears how much of the file has arrived. Whatever goes
   * wrong, and when it is stopped, the folder is gone afterwards.
   */
  async fetch(file: SignedFile, folder: string, onBytes: (bytes: number) => void, signal: AbortSignal): Promise<void> {
    try {
      await expecting(() => this.#fill(file, folder, onBytes, signal))
    } catch (error) {
      await removeFolder(folder)
      if (!(error instanceof UpdateFailure) || error.problem !== UPDATE_PROBLEM.space) throw error
      const missingBytes = needed(file) - await freeBytes(dirname(folder))
      throw new UpdateFailure(error.problem, "The download doesn't fit on the disk", { cause: error, missingBytes })
    }
  }

  async #fill(file: SignedFile, folder: string, onBytes: (bytes: number) => void, signal: AbortSignal): Promise<void> {
    const { layout } = this.#deps
    const { url, digest, size } = file
    // The archive goes only after it was unpacked.
    if (await freeBytes(folder) < needed(file)) throw new UpdateFailure(UPDATE_PROBLEM.space, "There isn't enough room to begin")
    const name = `download.${layout.archive}`
    const archive = join(folder, name)
    await downloadVerified(this.#deps, { url, digest, size, file: archive, onProgress: fraction => onBytes(Math.round(fraction * size)) }, signal)
    const { code } = await run({ ...layout.unpack(name), cwd: folder, env: process.env }, signal)
    if (code !== 0) {
      // The command names its reason only in the member's language. Less than the spare room means others took the space.
      const problem = await freeBytes(folder) < SPARE_BYTES ? UPDATE_PROBLEM.space : UPDATE_PROBLEM.refused
      throw new UpdateFailure(problem, `Unpacking ended with ${code}`)
    }
    await rm(archive)
  }
}

function needed({ size, unpacked }: SignedFile): number {
  return size + unpacked + SPARE_BYTES
}
